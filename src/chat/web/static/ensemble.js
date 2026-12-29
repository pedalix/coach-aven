// The browser never decides admission. Commands point to the exact run, goal and request the
// operator saw. Keep drafts and scroll position across refreshes. Only the local Web Chat
// renderer supplies HTML. The board and the provider transcripts stay plain text.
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
  const formatted = new Map(),
    receipts = new Map();
  function prose(text, cls = '') {
    const body = box('en-copy ' + cls);
    const html = formatted.get(text);
    if (typeof html === 'string') {
      body.classList.add('md');
      body.innerHTML = html;
    } else body.textContent = text;
    return body;
  }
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
  const amount = (n) => '$' + n.toFixed(n > 0 && n < 0.01 ? 4 : 2);
  const numberField = (min, max, initial, optional = false) => {
    const n = el('input');
    n.type = 'number';
    n.min = min;
    n.max = max;
    n.step = min;
    n.required = !optional;
    n.value = initial;
    return n;
  };
  const checkBox = (checked = false) => {
    const n = el('input');
    n.type = 'checkbox';
    n.checked = checked;
    return n;
  };
  const details = (id, name, ...children) => {
    const d = el('details', 'en-details', el('summary', '', name), box('en-detail-body', ...children));
    d.dataset.section = id;
    d.open = Array.from(panel.querySelectorAll('details[open]')).some((item) => item.dataset.section === id);
    return d;
  };
  const stamp = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const date = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const family = (m) => (m.agent === 'claude' ? 'Claude Code' : 'Codex');
  const person = (n) => (n === 'human' ? 'You' : n === 'system' ? 'Aven' : n);
  const author = (name) => {
    const m = data.run?.members.find((member) => member.name === name);
    return m ? m.name + ' · ' + family(m) : person(name);
  };
  const byline = (d) => (d.source === 'editor' ? 'You' : author(d.author));
  const turns = (n) => n + (n === 1 ? ' turn' : ' turns');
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
    archiveTarget,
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
    archiveTarget = undefined;
    current = id;
    epoch++;
    events = [];
    formatted.clear();
    receipts.clear();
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
      if (value.protocol !== 2 || (value.run && !value.run.controls))
        throw Error('This holder does not support team decisions and budgets. Update the holder before starting a run.');
      if (issue) {
        issue = false;
        if (!pending) warn('');
      }
      const prev = data?.run,
        next = value.run;
      if (
        next &&
        tab !== 'new' &&
        !dialog.open &&
        !panel.querySelector('textarea:focus,input:focus') &&
        ((!prev && (finished(next) || next.complete || next.limit || next.tickets.length)) ||
          (!prev?.complete && next.complete) ||
          (!prev?.limit && next.limit) ||
          (!prev?.tickets.length && next.tickets.length) ||
          (!prev?.report && next.report))
      )
        tab = 'review';
      current = value.run?.id;
      data = value;
      // History is paged, so retain the local rendering of earlier entries until
      // the run changes. Never take HTML from an event, a member or a peer.
      for (const [text, html] of value.webMarkdown || []) formatted.set(text, html);
      for (const [n, receipt] of Object.entries(value.webReceipts || {})) receipts.set(Number(n), receipt);
      events.push(...data.events);
      more = data.more;
      const signature = JSON.stringify([
        current,
        events.length,
        value.profile,
        value.checkLabels,
        value.brief,
        value.canInspectBrain,
        value.canArchive,
        value.run?.seq,
        value.run?.limit,
        value.run?.controls,
        value.notes?.map((n) => n.id),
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
      timer = setTimeout(
        refresh,
        generation !== epoch || more ? 20 : document.hidden ? 15000 : data?.run && !finished(data.run) ? 2500 : 6000,
      );
    }
  }
  const scope = () => ({ run: current, version: data?.run?.version, seq: data?.run?.seq });
  function send(a, captured = scope(), onSuccess) {
    const command = { ...captured, ...a, id: crypto.randomUUID() };
    if (a.op === 'start-team') {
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
      typeof description === 'string' ? note(description) : description,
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
      data.run.checks.filter((name) => !data.run.tickets.some((t) => t.check === name)).map((n) => [n, checkLabel(n)?.title || n]),
    );
    const text = input(500, 'Reason for the check');
    const purpose = box('en-purpose');
    s.onchange = () => purpose.replaceChildren(checkInfo(s.value));
    s.onchange();
    modal(
      'Request a check',
      'A separate approval is required for each invocation on the operator-prepared input.',
      [field('Named script', s), purpose, field('Reason', text)],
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
    const { profile, brief } = data;
    // A poll must never retarget an archival to a newer decision. Even when
    // another tab has finished that run, make the user leave this form first.
    const seen = archiveTarget;
    if (seen && (!data.canArchive || seen.run !== current || seen.version !== data.run?.version || seen.seq !== data.run?.seq))
      return box('en-alert', 'The previous review changed. Return to the run and review it again. Your draft is saved in this tab.');
    const previous = seen && data.run;
    const signature = JSON.stringify([profile, brief]);
    if (!drafts.has('startProfile')) drafts.set('startProfile', signature);
    if (drafts.get('startProfile') !== signature) {
      drafts.delete('permits');
      return box(
        'en-alert',
        note(
          'The project setup or prepared brief changed. Review the new defaults before starting. Your edited goal and budget are saved. Check permissions have been reset.',
        ),
        action('Review updated setup', () => {
          drafts.set('startProfile', signature);
          drafts.delete('starters');
          render();
        }),
      );
    }
    const goal = input(6000, 'Define a result, evidence and boundaries…', drafts.get('start') ?? brief?.goal ?? '');
    goal.rows = brief ? 9 : 4;
    goal.oninput = () => drafts.set('start', goal.value);
    const selected = new Set(drafts.get('starters') ?? brief?.starters ?? [profile.members[0].name]);
    const choices = box('en-choices');
    const budget = numberField(0.01, 1000000, drafts.get('budget') || '', true);
    budget.placeholder = 'No USD limit';
    budget.oninput = () => drafts.set('budget', budget.value);
    const start = el('button', 'btn primary', previous ? 'Archive previous and start' : 'Start run');
    const toggles = new Map();
    const update = () => {
      for (const m of profile.members) {
        const toggle = toggles.get(m.name);
        toggle.disabled = !!m.independentOf && !selected.has(m.independentOf);
        if (toggle.disabled) selected.delete(m.name);
        toggle.checked = selected.has(m.name);
      }
      drafts.set('starters', [...selected]);
      start.disabled = !selected.size;
    };
    for (const m of profile.members) {
      const toggle = checkBox();
      toggle.setAttribute('aria-label', m.name);
      toggles.set(m.name, toggle);
      toggle.onchange = () => {
        if (toggle.checked) selected.add(m.name);
        else selected.delete(m.name);
        update();
      };
      choices.append(
        el(
          'label',
          'en-choice',
          toggle,
          box('', row(title(m.name), badge(family(m))), note(m.role + (m.independentOf ? ' · Independent of ' + m.independentOf : ''))),
        ),
      );
    }
    update();
    const approved = new Set(drafts.get('permits') || []);
    const permissions = (profile.localChecks || []).map((name) => {
      const toggle = checkBox(approved.has(name));
      toggle.onchange = () => {
        if (toggle.checked) approved.add(name);
        else approved.delete(name);
        drafts.set('permits', [...approved]);
      };
      return { name, toggle };
    });
    const local = permissions.length
      ? details(
          'local',
          'Optional local checks · one use each',
          note(
            'Pre-approve individual scripts on the prepared revision ' +
              profile.revision.slice(0, 10) +
              '. A member chooses when to request one. The permission expires on pause, stop, extension or completion.',
          ),
          ...permissions.map(({ name, toggle }) => {
            const info = checkLabel(name, profile.revision);
            return el(
              'label',
              'en-choice',
              toggle,
              box(
                '',
                title('Allow once · ' + (info?.title || name)),
                info ? note(info.action + ' ' + info.scope) : null,
                info ? note('Script · ' + name) : null,
              ),
            );
          }),
        )
      : null;
    const form = el(
      'form',
      'en-start',
      label('en-eyebrow', 'NEW RUN'),
      el('h2', '', 'What should the team deliver?'),
      previous
        ? box(
            'en-purpose',
            title('Previous review · ' + date(previous.created)),
            note(data.webTitle),
            note('Starting keeps the previous report in History without accepting or declining it. This closes that run permanently.'),
          )
        : null,
      brief
        ? box(
            'en-purpose',
            title(brief.title),
            note('Prepared for this revision. Edit the goal and team before starting. Checks require a separate choice.'),
            row(
              action(
                'Use prepared brief',
                () => {
                  goal.value = brief.goal;
                  drafts.set('start', goal.value);
                  selected.clear();
                  for (const name of brief.starters) selected.add(name);
                  update();
                },
                'small',
              ),
              action(
                'Clear goal',
                () => {
                  goal.value = '';
                  drafts.set('start', '');
                  goal.focus();
                },
                'small',
              ),
            ),
          )
        : null,
      field('Goal', goal),
      title('Starting members'),
      choices,
      note(
        'Choose one or more. Members can recruit up to ' +
          profile.limits.members +
          ' members in the shared sandbox. A joint conclusion uses one additional turn.',
      ),
      local,
      field('Optional budget · USD equivalent', budget),
      note(
        'Stops new turns at the upper estimate or an unknown price. Work already running can go over. Subscription estimates are not charges.',
      ),
      row(start),
      limits(profile.limits),
    );
    form.onsubmit = (e) => {
      e.preventDefault();
      send(
        {
          op: previous ? 'start-next' : 'start-team',
          text: goal.value,
          starters: [...selected],
          revision: profile.revision,
          setup: profile.setup,
          permits: permissions.filter((x) => x.toggle.checked).map((x) => x.name),
          budgetUsd: budget.value ? Number(budget.value) : undefined,
        },
        seen || {},
        () => {
          drafts.delete('startProfile');
          drafts.delete('start');
          drafts.delete('starters');
          drafts.delete('budget');
          drafts.delete('permits');
        },
      );
    };
    const people = box('en-start-team', title('Commitments'), ...profile.members.map((m) => member(m, false)), memory(data.run));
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
    const state = stopped ? 'stopped' : m.flight ? (m.flight.review ? 'reviewing' : m.flight.sent ? 'working' : 'queued') : m.state;
    const meta = row(
      who(m.name),
      box('en-identity', title(m.name), label('en-muted', family(m))),
      state ? badge(state, ['failed', 'uncertain', 'quota', 'stopped'].includes(state) ? 'warn' : state === 'done' ? 'ok' : '') : null,
    );
    const body = box('en-member', meta, el('p', 'en-role', m.role), prose(m.task, 'en-muted'));
    if (clean) body.append(badge('Independent of ' + m.independentOf));
    if (m.state)
      body.append(
        note(
          [
            turns(m.turns),
            count(m.tokens) + ' tokens',
            m.spend && m.turns ? price(m) : '',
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
      const can = data.run.controls;
      const controls = row();
      if (can.work)
        controls.append(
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
        );
      if (stopped && !data.run.changed) controls.append(action('Lift stop', () => send({ op: 'resume', to: m.name }), 'small'));
      else if (can.work && m.state !== 'done') controls.append(action('Stop', () => hold(m.name), 'small danger'));
      const blocked =
        data.run.tickets.some((t) => t.asker === m.name && t.kind !== 'objection') || data.run.claims.some((q) => q.queue.includes(m.name));
      if (can.work && !stopped && !blocked && !m.flight && ['failed', 'uncertain', 'quota', 'waiting'].includes(m.state))
        controls.append(
          action(
            'Resume member',
            () =>
              explain('retry', 'Resume member', 'Verify the last operation first. Describe what happened and how to continue.', {
                to: m.name,
              }),
            'small',
          ),
        );
      if (m.state === 'uncertain')
        controls.append(
          action(
            'Confirm idle',
            () =>
              explain(
                'confirm-idle',
                'Confirm idle',
                'Verify the previous turn has ended. Record its outcome without starting another turn.',
                {
                  to: m.name,
                },
              ),
            'small',
          ),
        );
      if (controls.childElementCount) body.append(controls);
    }
    return body;
  }
  function team(r) {
    const active = !finished(r);
    const list = box('en-roster', ...r.members.map((m) => member(m, active)));
    if (active && r.controls.work && r.members.length < r.limits.members) list.append(action('Add member', invite));
    if (r.claims.length) list.append(title('Exclusive resources'));
    for (const q of r.claims)
      list.append(
        box(
          'en-ticket',
          title(q.name),
          note(q.owner + ' since ' + stamp(q.since)),
          q.queue.length ? note('Queue · ' + q.queue.join(' → ')) : null,
          active && !r.changed && !r.members.some((m) => m.name === q.owner && (m.flight || m.state === 'uncertain'))
            ? action(
                'Release',
                () =>
                  explain('release', 'Release resource', 'Verify the owner is no longer using ' + q.name + '.', { resource: q.name }, 500),
                'small',
              )
            : null,
        ),
      );
    list.append(limits(r.limits));
    return list;
  }
  function checkLabel(name, revision = data.run?.revision) {
    if (revision !== data.profile.revision || (!data.profile.checks.includes(name) && !data.run?.checks.includes(name))) return;
    return data.checkLabels?.[name];
  }
  function checkInfo(name) {
    const info = checkLabel(name);
    return box(
      'en-purpose',
      title(info?.title || name),
      info ? el('p', '', info.action) : null,
      note(info?.scope || 'This script runs on the prepared project copy. It does not test a member’s working copy.'),
      info ? note('Script · ' + name) : null,
    );
  }
  function checkReceipt(e) {
    const receipt = receipts.get(e.n);
    if (!receipt) return box('en-receipt', note('Aven · #' + e.n), el('div', 'en-copy', e.text));
    const { name, passed, exit } = receipt,
      info = checkLabel(name);
    const ask = events.find((x) => x.n === e.ref && x.kind === 'check' && x.version === e.version);
    const approved = events.findLast(
      (x) => x.n < e.n && x.ref === e.ref && x.version === e.version && ['approve', 'allocate'].includes(x.kind),
    );
    const permission = approved?.kind === 'allocate' ? 'Allowed once at start' : approved ? 'Approved once' : '';
    const result = passed
      ? info?.success || 'The script exited successfully. This confirms only the configured check.'
      : 'The script exited with code ' + exit + '. Its expected result was not confirmed.';
    return box(
      'en-receipt',
      row(
        badge(passed ? 'Script completed' : 'Script failed', passed ? 'ok' : 'warn'),
        title(info?.title || name),
        label('en-muted', 'Aven · #' + e.n),
      ),
      el('p', '', result),
      note(info?.scope || 'The script used the prepared input. Changes in a member’s working copy were outside its scope.'),
      note([e.to ? 'Requested by ' + author(e.to) : '', permission].filter(Boolean).join(' · ')),
      details(
        'script-' + e.n,
        'Script details',
        info ? el('p', '', info.action) : null,
        ask ? box('', title('Request #' + ask.n), prose(ask.text)) : null,
        note('Script · ' + name + ' · exit ' + exit + ' · input ' + data.run.revision.slice(0, 10)),
      ),
    );
  }
  function ticket(t, active) {
    const ref = t.id;
    const card = box(
      'en-ticket',
      row(badge(t.kind, 'warn'), title(author(t.asker)), label('en-muted', '#' + ref + ' · ' + t.state)),
      t.check ? checkInfo(t.check) : null,
      prose(t.text),
    );
    if (!active || (data.run.changed && t.state !== 'uncertain')) return card;
    if (t.check) {
      if (t.state === 'open')
        card.append(
          row(
            data.run.controls.work &&
              !data.run.members.some((m) => m.name === t.asker && m.stop) &&
              !data.run.tickets.some((x) => x.check && x.state !== 'open')
              ? action(
                  'Approve once',
                  () =>
                    modal(
                      'Run ' + t.check + '?',
                      'Privileged check on the prepared input at ' +
                        data.run.revision.slice(0, 10) +
                        '. Valid for 60 seconds. Once started, it will finish even if you stop the team.',
                      [checkInfo(t.check), prose(t.text)],
                      'Approve once',
                      () => ({ op: 'approve', ref }),
                    ),
                  'primary',
                )
              : null,
            action('Decline', () => explain('deny', 'Decline check', prose(t.text), { ref })),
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
      const verb =
        t.kind === 'time'
          ? 'Reply without extending'
          : t.kind === 'objection'
            ? 'Resolve'
            : t.kind === 'commitment'
              ? 'Record finding'
              : 'Answer';
      card.append(
        row(
          t.state === 'open' && t.asker !== 'human' ? action('Take', () => send({ op: 'take', ref })) : null,
          action(verb, () => explain('answer', verb, prose(t.text), { ref }, 3000), 'primary'),
        ),
      );
    }
    return card;
  }
  function price(r) {
    const s = r.spend;
    if (!s) return r.priced ? amount(r.cost) + ' partial' : 'Price unknown';
    if (!s.quoted && !s.priced) return s.missing ? 'Price unknown' : 'Awaiting usage';
    const range = s.upper > s.estimate ? '–' + amount(s.reported + s.upper) : '';
    return (
      amount(s.reported + s.estimate) +
      range +
      (s.quoted ? ' est.' : ' reported') +
      (s.missing ? ' · partial' : '') +
      (r.budgetUsd ? ' / ' + amount(r.budgetUsd) : '')
    );
  }

  function costNotes(r) {
    const s = r.spend;
    const lines = [
      amount(s.reported) + ' reported by the provider · ' + turns(s.priced),
      amount(s.estimate) + (s.upper > s.estimate ? '–' + amount(s.upper) : '') + ' estimated at standard text rates · ' + turns(s.quoted),
      s.missing ? turns(s.missing) + ' without a price. The total is incomplete.' : '',
      s.assumed ? 'Older run. Assumed the configured Codex model ' + s.assumed + ' for missing model IDs.' : '',
      s.models.length ? s.models.join(', ') + (s.dates.length ? ' · rates ' + s.dates.join(', ') : '') : '',
      s.upper > s.estimate ? 'One or more turns may include long-context requests. The budget uses the upper estimate.' : '',
      s.input + s.cache + s.writes + s.output
        ? count(s.input) +
          ' uncached input · ' +
          count(s.cache) +
          ' cache reads · ' +
          count(s.writes) +
          ' cache writes · ' +
          count(s.output) +
          ' output'
        : '',
      s.subscription +
        ' subscription ' +
        (s.subscription === 1 ? 'turn' : 'turns') +
        ' · ' +
        s.key +
        ' API key ' +
        (s.key === 1 ? 'turn' : 'turns') +
        '. API equivalents exclude subscription fees and infrastructure.',
      r.budgetUsd ? 'New turns stop at ' + amount(r.budgetUsd) + ' or a missing price. Active work can go over.' : 'No USD limit set.',
    ];
    return lines.filter(Boolean);
  }
  async function inspectBrain(topic = 'list') {
    const page = box('en-history', note('Opening project notes…'));
    const close = action('Done', () => dialog.close());
    dialog.replaceChildren(el('h2', '', 'Learned project notes'), page, close);
    if (!dialog.open) dialog.showModal();
    try {
      const value = await response(await fetch(endpoint + '?brain=' + encodeURIComponent(topic), { signal: AbortSignal.timeout(20000) }));
      if (!dialog.open || !page.isConnected) return;
      if (topic === 'list') {
        if (!Array.isArray(value.topics)) throw Error('This holder does not provide project notes.');
        page.replaceChildren(
          note(
            value.topics.length
              ? 'Shared working knowledge. Check the source before acting. Only you can pin a decision.'
              : 'No shared topics yet. Primary members can add notes as they work.',
          ),
          ...value.topics.map((n) => action(n.title + (n.changed ? ' · ' + date(n.changed) : ''), () => inspectBrain(n.id))),
        );
      } else {
        if (!value.topic) throw Error('This topic is unavailable.');
        const n = value.topic;
        const body = box('en-copy md');
        const html = value.webMarkdown?.find(([text]) => text === n.text)?.[1];
        if (typeof html === 'string') body.innerHTML = html;
        else body.textContent = n.text;
        page.replaceChildren(
          row(action('All notes', () => inspectBrain(), 'small')),
          title(n.title),
          note([n.kind, n.member && 'Updated by ' + n.member, n.changed && date(n.changed)].filter(Boolean).join(' · ')),
          body,
        );
      }
    } catch (e) {
      page.replaceChildren(
        note(e.message),
        action('Retry', () => inspectBrain(topic), 'small'),
      );
    }
  }
  function memory(r) {
    const notes = data.notes || [];
    const items = [
      data.canInspectBrain ? row(action('Learned project notes', () => inspectBrain(), 'small')) : null,
      title('Pinned decisions · ' + notes.length + ' / 12'),
      note(
        'Both providers see these project notes on future primary turns. Independent readers start blind. Removing a note does not erase existing conversations.',
      ),
    ];
    if (r) {
      const editable = !finished(r) || (offset === 0 && !data.history.some((h) => h.active));
      for (const n of notes)
        items.push(
          box(
            'en-sources',
            prose(n.text),
            row(
              note(n.run.slice(0, 8) + ' · v' + n.version + ' · #' + n.n + ' · ' + n.revision.slice(0, 10)),
              editable
                ? action(
                    'Remove',
                    () =>
                      modal(
                        'Remove from memory?',
                        'Future turns will no longer receive this note.',
                        [prose(n.text)],
                        'Remove',
                        () => ({ op: 'forget', ref: n.id }),
                        true,
                      ),
                    'small',
                  )
                : null,
            ),
          ),
        );
      if (!finished(r) && !r.changed && notes.length < 12)
        items.push(
          row(
            action(
              'Pin note',
              () => explain('remember', 'Pin note', 'Store one project decision. No credentials or personal data.', {}, 800),
              'small',
            ),
          ),
        );
    }
    return details('memory', 'Project memory', ...items);
  }
  function accept(r) {
    const d = r.decision;
    const text = input(4000, 'Your conclusion', d?.summary || '');
    text.rows = 5;
    const pin = checkBox();
    const saved = input(800, 'One reusable decision', (d?.summary || '').slice(0, 800));
    saved.disabled = true;
    const fields = [field('Decision', text)];
    if (!r.changed && data.notes.length < 12) {
      const entry = field('Project note · shared with future primary members', saved);
      entry.hidden = true;
      pin.onchange = () => {
        entry.hidden = saved.disabled = !pin.checked;
      };
      fields.push(el('label', 'en-choice', pin, 'Save a decision to project memory'), entry);
    }
    modal(
      'Accept and finish',
      'Accept the team result as a whole. Your decision and the original evidence will remain in history.',
      fields,
      'Accept and finish',
      () => ({ op: 'accept', text: text.value, remember: pin.checked, note: pin.checked ? saved.value : undefined }),
    );
  }
  function moreTime(r, feedback = false) {
    const extra = numberField(1, 10080, r.handover.requested || 30);
    const text = input(2000, 'Describe the missing evidence or correction');
    const fields = feedback ? [field('One instruction for the team', text)] : [];
    const add = !feedback || r.controls.timedOut;
    if (add) fields.push(field('Extra minutes', extra));
    const message = add
      ? 'Time is added to the later of now and the current deadline. This covers all open time requests. Turn, token and USD limits remain. Stops and uncertain outcomes stay in place. Unused check approvals expire.'
      : 'The first primary member gets your feedback and can coordinate with the others. The previous conclusion stays in the journal.';
    modal(
      feedback ? 'Request changes' : 'Extend time',
      message,
      fields,
      feedback ? (add ? 'Extend and return' : 'Return to team') : 'Extend time',
      () => ({
        op: feedback ? 'return' : 'extend',
        minutes: add ? Number(extra.value) : undefined,
        text: feedback ? text.value : undefined,
      }),
    );
  }
  function editorial(r) {
    const result = input(2400, 'What does the evidence show?');
    const dissent = input(1000, 'What conflicts, if anything?');
    const gaps = input(1000, 'What is unknown?');
    const next = input(800, 'Next step');
    modal(
      'Write a summary',
      'Optional fallback when the automatic review did not run. This does not accept or dispatch work.',
      [field('Summary', result), field('Disagreement', dissent), field('Unverified', gaps), field('Next', next)],
      'Save draft',
      () => ({
        op: 'draft',
        draft: {
          summary: result.value,
          dissent: dissent.value,
          gaps: gaps.value,
          next: next.value,
          refs: r.members.map((m) => m.result.n),
          verdict: 'unverified',
        },
      }),
    );
  }
  const sources = {
    reviewer: 'Fresh review after an independent reading',
    team: 'Team synthesis',
    editor: 'Editorial draft',
    single: 'Single submission',
  };
  const verdicts = { supported: 'Supported', concerns: 'Concerns', unverified: 'Unverified' };
  const methods = {
    reviewer: 'After a separate first reading, a fresh session compared the submitted evidence and check records. It did not rerun tests.',
    team: 'A fresh session of this team member compared the submissions and check records. It did not rerun tests.',
    editor: 'You wrote this summary from the available evidence.',
    single: 'One member submitted this result. No separate review ran.',
  };
  function assessment(r) {
    const d = r.decision;
    const identity = d.source === 'editor' ? 'human' : d.author;
    const lead = prose(d.summary, 'en-lead');
    const body = box(
      'en-decision',
      row(
        who(identity),
        box('en-identity', title(byline(d)), label('en-muted', sources[d.source] + ' · #' + d.n)),
        badge(verdicts[d.verdict], d.verdict === 'supported' ? 'ok' : 'warn'),
      ),
      note(methods[d.source]),
      lead,
    );
    // Older reports often append a long investigation log after a self-contained
    // opening paragraph. Move whole rendered blocks, never split a link or fence.
    const first = lead.firstElementChild;
    if (
      ['team', 'reviewer'].includes(d.source) &&
      first?.tagName === 'P' &&
      first.textContent.length > 70 &&
      lead.textContent.length - first.textContent.length > 550
    ) {
      const rest = box('en-copy md');
      while (first.nextSibling) rest.append(first.nextSibling);
      body.append(details('analysis-' + d.n, 'Supporting observations', rest));
    }
    for (const [heading, value] of [
      ['Next step', d.next],
      ['Disagreement', d.source === 'single' ? '' : d.dissent],
      ['Unverified', d.gaps],
    ])
      if (value) body.append(box('en-line', title(heading), prose(value)));
    const links = row(note('Based on'));
    for (const n of d.refs) {
      const m = r.members.find((x) => x.result?.n === n);
      if (!m) continue;
      links.append(
        action(
          author(m.name) + ' · #' + n,
          () => {
            const evidence = panel.querySelector('[data-section="evidence"]');
            const item = evidence.querySelector('[data-submission="' + n + '"]');
            if (!item) return;
            evidence.open = true;
            item.focus({ preventScroll: true });
            item.scrollIntoView({ block: 'start' });
          },
          'small',
        ),
      );
    }
    body.append(links);
    return body;
  }
  function receiptText(e) {
    const receipt = receipts.get(e.n);
    if (!receipt) return e.text;
    const info = checkLabel(receipt.name);
    return [
      info?.title,
      receipt.passed ? info?.success : 'Script failed with exit code ' + receipt.exit,
      info?.scope,
      e.to ? 'Requested by ' + author(e.to) : '',
      e.text,
    ]
      .filter(Boolean)
      .join('\n');
  }
  function saveReport(r) {
    const lines = [
      r.slug + ' · ' + r.id + ' · ' + r.status,
      'Goal v' + r.version + ' · ' + r.revision,
      r.goal,
      '',
      ...(r.report ? ['Operator decision', r.report, ''] : []),
      ...(r.decision
        ? [
            sources[r.decision.source] + ' · ' + verdicts[r.decision.verdict],
            byline(r.decision) + ' · #' + r.decision.n,
            methods[r.decision.source],
            r.decision.summary,
            'Disagreement · ' + r.decision.dissent,
            'Gaps · ' + r.decision.gaps,
            'Next · ' + r.decision.next,
            'Submissions · ' +
              r.decision.refs
                .map((n) => '#' + n + ' ' + author(r.members.find((m) => m.result?.n === n)?.name || 'Unknown author'))
                .join(', '),
            '',
          ]
        : !r.report
          ? ['Handover', r.handover.next, '']
          : []),
      ...costNotes(r),
      '',
      turns(r.turns) + ' · ' + count(r.tokens) + ' tokens · ' + price(r),
      'Open commitments · ' + (r.watch.open.join(', ') || 'none'),
      ...r.watch.attention,
      ...r.members.flatMap((m) => [
        '',
        m.name + ' · ' + family(m) + ' · ' + m.state + (m.result ? ' · #' + m.result.n : ''),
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
        .map((e) => '#' + e.n + ' v' + e.version + ' ' + author(e.actor) + ' · ' + e.kind + ' · ' + receiptText(e)),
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
    const c = r.controls,
      h = r.handover,
      d = r.decision;
    const pending = c.summarising || r.pendingReview;
    const heading = d
      ? 'Team conclusion'
      : r.report
        ? 'Operator decision'
        : pending
          ? 'Preparing one conclusion'
          : r.complete
            ? 'Evidence ready'
            : r.limit
              ? 'Work paused at the limit'
              : r.tickets.length
                ? 'Your input is needed'
                : 'Progress';
    const result = box(
      'en-review',
      box('en-section-heading', el('h2', '', heading), !data.more ? action('Save report', () => saveReport(r), 'small') : null),
    );
    if (r.report) result.append(box('en-owner', d ? title('Operator decision') : null, prose(r.report)));
    if (d) {
      result.append(assessment(r));
    } else if (!r.report) {
      result.append(note(h.done + ' of ' + h.total + ' commitments submitted · ' + r.watch.busy + ' running'));
      if (pending) {
        const writer = r.members.find((m) => m.flight?.review);
        result.append(
          note(
            (writer ? author(writer.name) + ' is comparing' : 'A fresh session will compare') +
              ' the submitted evidence in one separate turn. Acceptance stays with you.',
          ),
        );
      } else {
        if (h.latest && !r.complete)
          result.append(
            box('en-sources', title('Last recorded progress · #' + h.latest.n), prose(h.latest.text), prose(h.latest.evidence, 'en-muted')),
          );
        if (h.remaining.length)
          result.append(
            details(
              'remaining',
              'Remaining work · ' + h.remaining.length,
              ...h.remaining.map((m) => box('en-line', title(author(m.name)), prose(m.task, 'en-muted'))),
            ),
          );
        result.append(note(h.next));
      }
    }
    const checks = r.proofs || [];
    if (checks.length)
      result.append(
        box(
          'en-checks',
          title('Checks and decisions'),
          r.earlierProofs ? note('Most recent 20. See the board for earlier records.') : null,
          ...checks.map((e) =>
            e.kind === 'checked'
              ? checkReceipt(e)
              : box('en-receipt', row(badge('#' + e.n), title(author(e.actor)), note(e.kind)), prose(e.text)),
          ),
        ),
      );
    if (active && r.watch.attention.length) result.append(box('en-alert', r.watch.attention.join(' ')));
    const permits = [...(r.permits || []), ...r.tickets.filter((t) => t.advance && t.state === 'approved').map((t) => t.check)];
    if (active && !r.changed && permits.length)
      result.append(
        row(
          note('Allowed once · ' + permits.join(', ')),
          action('Withdraw unused permissions', () => send({ op: 'withdraw' }), 'small'),
        ),
      );
    if (active && r.tickets.length) result.append(title('Open requests'), ...r.tickets.map((t) => ticket(t, active)));
    if (active) {
      const actions = row();
      if (c.accept) actions.append(action('Accept and finish', () => accept(r), 'primary'));
      if (c.review)
        actions.append(
          action(
            'Review evidence',
            () =>
              modal(
                'Review evidence?',
                'A fresh session will use one turn and the remaining budget to write one assessment. The original submissions stay intact.',
                [],
                'Review evidence',
                () => ({ op: 'review' }),
              ),
            'primary',
          ),
        );
      if (c.return && !pending) actions.append(action('Request changes', () => moreTime(r, true)));
      if (c.accept && c.close)
        actions.append(
          action(
            'Decline and close',
            () =>
              explain('close', 'Decline and close', 'Record why you are declining the result. The evidence remains available.', {}, 4000),
            'small',
          ),
        );
      if (r.complete && !d && !pending && !r.changed) actions.append(action('Write a summary', () => editorial(r)));
      if (c.work) {
        actions.append(
          action('Take a task', () =>
            explain('commit', 'Take a task', 'Name an observation you will provide. The team can see this commitment.'),
          ),
        );
        if (r.checks.some((x) => !r.tickets.some((t) => t.check === x))) actions.append(action('Request check', requestCheck));
      }
      if (actions.childElementCount) result.append(actions);
      if (c.accept)
        result.append(
          note(
            c.return
              ? 'Accept one team result or send one correction. No individual ratings are required.'
              : 'The report is ready for your decision. No work will restart.',
          ),
        );
    }
    const evidence = r.members.map((m) => {
      const card = box('en-evidence', row(who(m.name), title(author(m.name)), m.result ? note('#' + m.result.n) : null), note(m.role));
      if (m.result) {
        card.tabIndex = -1;
        card.dataset.submission = m.result.n;
        card.append(prose(m.result.text), box('en-sources', title('Evidence'), prose(m.result.evidence)));
      } else {
        card.append(prose(m.task, 'en-muted'));
        if (m.checkpoint) card.append(title('Last checkpoint'), prose(m.checkpoint.text), prose(m.checkpoint.evidence, 'en-sources'));
      }
      return card;
    });
    result.append(
      details('evidence', 'Original evidence · ' + h.done + ' of ' + h.total, ...evidence),
      details(
        'costs',
        'Usage and limits · ' + price(r),
        note(
          r.turns +
            '/' +
            r.limits.turns +
            ' turns · ' +
            count(r.tokens) +
            '/' +
            count(r.limits.tokens) +
            ' tokens · ' +
            Math.round(r.watch.elapsed / 1000) +
            's elapsed',
        ),
        ...costNotes(r).map(note),
        note('Execution window · ' + date(r.created) + ' – ' + date(r.until)),
      ),
      memory(r),
    );
    return result;
  }

  const groups = {
    discussion: [
      'closing',
      'review',
      'conclusion',
      'return',
      'superseded',
      'review-ended',
      'handover',
      'extend',
      'time',
      'hold',
      'nudge',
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
      'permit',
      'allocate',
      'withdraw',
      'conclusion',
      'review',
      'return',
      'superseded',
      'review-ended',
      'handover',
      'extend',
      'time',
      'hold',
      'nudge',
      'remember',
      'forget',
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
  const eventNames = {
    submit: 'Member result',
    reply: 'Session reply',
    checkpoint: 'Progress',
    conclusion: 'Conclusion',
    checked: 'Script result',
    check: 'Check request',
    accept: 'Accepted',
    close: 'Closed',
  };
  function eventBody(e) {
    const r = data.run;
    if (e.kind === 'checked') return checkReceipt(e);
    if (e.kind === 'review' && e.actor === 'system' && e.to)
      return note('Aven started a separate session of ' + author(e.to) + ' to compare the submitted evidence.');
    if (e.kind === 'conclusion' && r.decision?.n === e.n)
      return box(
        'en-purpose',
        note(methods[r.decision.source]),
        prose(r.decision.summary),
        row(
          action(
            'Read full review',
            () => {
              tab = 'review';
              render();
            },
            'small',
          ),
        ),
      );
    const m = r.members.find((x) => x.name === e.actor);
    const part = e.kind === 'submit' ? m?.result : e.kind === 'checkpoint' ? m?.checkpoint : null;
    if (part?.n === e.n) return box('en-purpose', prose(part.text), details('source-' + e.n, 'Evidence', prose(part.evidence)));
    if (e.actor === 'system') return el('div', 'en-copy', e.text);
    return prose(e.text);
  }
  function entries(node, follow) {
    const f = groups[kind];
    const query = search.toLocaleLowerCase();
    const seen = events.filter(
      (e) =>
        (!f || f.includes(e.kind)) &&
        (!actor || [e.actor, e.to].includes(actor)) &&
        (!query ||
          [e.text, e.kind, eventNames[e.kind], author(e.actor), e.to && author(e.to), receipts.get(e.n) && receiptText(e)]
            .join(' ')
            .toLocaleLowerCase()
            .includes(query)),
    );
    const rows = seen.map((e) => {
      const meta = row(
        title(author(e.actor)),
        e.to ? label('en-muted', '→ ' + author(e.to)) : null,
        badge(
          eventNames[e.kind] || e.kind,
          ['failed', 'objection', 'quota', 'uncertain', 'stop'].includes(e.kind) ? 'warn' : e.kind === 'submit' ? 'ok' : '',
        ),
        label('en-time', stamp(e.at) + ' · #' + e.n + (e.ref ? ' ↩ #' + e.ref : '') + ' · v' + e.version),
      );
      const entry = el(
        'article',
        'en-entry' + (e.actor === 'system' ? ' en-log' : ''),
        who(e.actor),
        box('en-content', meta, eventBody(e)),
      );
      entry.dataset.event = e.n;
      return entry;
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
    const people = select(
      'Filter member',
      [['', 'Everyone'], ['human', 'You'], ['system', 'Aven'], ...r.members.map((m) => [m.name, author(m.name)])],
      actor,
    );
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
    if (r.controls.work) {
      const to = select('Recipient', [['all', 'All primary members'], ...r.members.map((m) => [m.name, author(m.name)])], drafts.get('to'));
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
      const c = r.controls;
      if (c.pause) nav.append(action('Pause', () => send({ op: 'pause' })));
      if (c.resume) nav.append(action('Resume team', () => send({ op: 'resume' }), 'primary'));
      if (c.stop) nav.append(action('Stop', () => hold(), 'danger'));
      if (c.extend) nav.append(action('Extend time', () => moreTime(r), c.timedOut || r.handover.requested ? 'primary' : ''));
      if (r.status === 'paused' && !r.limit && c.close && !r.changed && !r.members.some((m) => m.stop))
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
      if (c.close && !c.accept)
        nav.append(
          action(
            'Close incomplete',
            () => explain('close', 'Close incomplete', 'Record what remains and why. This ends the run without accepting it.', {}, 4000),
            'small',
          ),
        );
    }
    if ((active && data.canArchive) || (!data.history.some((h) => h.active) && offset === 0))
      nav.append(
        action(
          'New run',
          () => {
            archiveTarget = active ? scope() : undefined;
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
        r && tab !== 'new'
          ? badge(
              finished(r)
                ? r.status
                : r.status !== 'active'
                  ? r.status
                  : r.controls.summarising || r.pendingReview
                    ? 'Reviewing evidence'
                    : r.complete && r.decision
                      ? 'Ready for review'
                      : r.limit
                        ? 'At limit'
                        : r.complete || r.tickets.length || r.watch.attention.length
                          ? 'Needs attention'
                          : 'Active',
              (r.complete && r.decision && !finished(r)) || r.status === 'accepted' ? 'ok' : r.tickets.length || r.limit ? 'warn' : '',
            )
          : null,
      ),
      row(
        data.canInspectBrain ? action('Brain', () => inspectBrain(), 'small') : null,
        data.history.length ? action('History', history, 'small') : null,
      ),
    );
    const children = [header];
    if (!r || tab === 'new') {
      if (r)
        children.push(
          box(
            'en-back',
            action('Back to run', () => {
              archiveTarget = undefined;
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
        el('summary', '', label('en-eyebrow', 'GOAL V' + r.version), label('en-summary', data.webTitle || r.goal)),
        prose(r.goal),
        note('Prepared project revision · ' + r.revision),
      );
      goal.open = panel.querySelector('.en-goal')?.open || false;
      const used = [
        r.turns + '/' + r.limits.turns + ' turns',
        count(r.tokens) + ' tokens',
        price(r),
        finished(r)
          ? date(r.created)
          : r.complete && r.decision
            ? 'Ready · ' + Math.round(r.watch.elapsed / 1000) + 's elapsed'
            : Math.max(0, Math.ceil((r.until - data.now) / 60000)) + ' min left',
      ];
      children.push(goal, box('en-control', note(used.join(' · ')), controls(r)));
      if (r.limit || r.changed)
        children.push(
          box(
            'en-alert',
            r.changed
              ? r.controls.accept
                ? 'The project setup changed after this review. You can decide on this report or keep it in History when starting a new run.'
                : 'Configuration changed. Execution suspended.'
              : r.limit + '. New turns are blocked.',
          ),
        );
      if (r.watch.closing && !r.changed)
        children.push(
          box(
            'en-alert',
            'Time is nearly up. The team can submit findings or request more time. If time runs out, review the handover here.',
          ),
        );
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
      else {
        const view = box('en-scroll', tab === 'team' ? team(r) : review(r));
        view.dataset.tab = tab;
        children.push(view);
      }
    }
    panel.replaceChildren(...children);
    const feed = panel.querySelector('.en-events');
    if (feed) feed.scrollTop = follow ? feed.scrollHeight : scroll;
    const next = panel.querySelector('.en-scroll');
    if (inner && next && inner.dataset.tab === next.dataset.tab) next.scrollTop = inner.scrollTop;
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
