import { createHash } from 'node:crypto';
import { NodeFiles } from '../node/files.js';
import { boundGrant, reject, type OwnerContext, type PersonalHandler } from '../node/personal.js';
import { shows } from '../node/serve.js';
import { keyFor } from '../surfaces.js';
import { resolveBySlug } from '../../projects.js';
import { isHostProject } from '../../hostproject.js';
import type { SharedDeps } from '../root.js';
import type { WebServerDeps } from './server.js';
import { privateConv, roomConv } from './keys.js';
import { findUpload, toRef } from './files.js';
import { visibleFor } from '../journal.js';
import { lastNews } from './unread.js';
import { log } from '../../log.js';
import { ownsPrivateHistory } from '../../org/ownerlogin.js';

export function servePersonal(
  d: Pick<WebServerDeps, 'cfg' | 'driver' | 'history' | 'filesRoot' | 'core' | 'reg'> &
    Pick<SharedDeps, 'surface' | 'engine'> & { operator: (u: string) => boolean;ctx?:OwnerContext },
): PersonalHandler {
  const files = new NodeFiles(d.filesRoot, d.cfg.maxFileMb * 1024 * 1024);
  return (g, r, valid, verified) => {
    // The local web identity is fixed by the holder, never by the sender.
    const user = g.owner?.user ?? 'local';
    const room=r.room===true;
    if ((r.room!==undefined && (!room || !g.owner)) || (r.thread!==undefined && (!room || typeof r.thread!=='string' || !r.thread))) return reject();
    const project = resolveBySlug(d.reg.current, g.project);
    const allowed = () =>
      (g.owner ? boundGrant(g,d.ctx,d.cfg,d.operator,verified) : d.cfg.auth === 'none') &&
      (!g.owner || g.driver!=='host' || !!d.ctx?.contexts().some(c=>c.own && c.key===g.owner?.orgKey)) &&
      d.operator(user) &&
      !!project &&
      project.webRoom !== false &&
      resolveBySlug(d.reg.current, g.project) === project &&
      isHostProject(project) === (g.driver === 'host') &&
      valid();
    if (!project || !allowed()) return reject();

    const conv = room ? roomConv(project.slug) : privateConv(user, project.slug);
    if (!room && g.owner) {
      const holder = d.ctx?.me();
      if (!d.ctx || !holder || !ownsPrivateHistory(d.ctx.dir, conv, g.owner.orgKey, holder.key, g.owner.person)) return reject();
    }
    const c = d.history.conversation(conv);
    const scope = JSON.stringify([g.key, g.issuer, g.subject, g.until, conv, ...(g.owner?[g.owner]:[])]);
    if(g.owner && verified) log.info(`web owner ${verified.person} via ${verified.name} (${verified.key}) in ${g.org} (${g.owner.orgKey}) entry ${d.ctx?.contexts().find(x=>x.name===g.org)?.entry.number} generation ${verified.generation} ${r.op} ${room?'room':'private'} ${project.slug}`);
    const visible=(m:ReturnType<typeof c.message>)=>!!m && !m.cmd && !m.priv && (room?!m.visibleTo:visibleFor(user,m.visibleTo));
    const eligible=(m:ReturnType<typeof c.message>)=>visible(m) && (!m?.thread || visible(c.message(m.thread)));
    if (r.thread && (!eligible(c.message(r.thread)) || c.message(r.thread)?.thread)) return reject();
    if (r.op === 'info') return 'personal-v1';
    // The sidebar only needs the time of the last answer. Keep the conversation on
    // its holder until the viewer actually opens it.
    if (r.op === 'activity') return { at: lastNews(c.all().filter(eligible), user) ?? '' };
    if (r.op === 'read') {
      const after = r.after ?? 0;
      if (!Number.isSafeInteger(after) || after < 0 || after > c.seq) return reject();
      const messages = new Map();
      let cursor = after,
        bytes = 0;
      for (const e of c.since(after)) {
        const m = c.message(e.id);
        if (m && eligible(m) && !messages.has(e.id)) {
          bytes += Buffer.byteLength(JSON.stringify(m));
          if (bytes > 220000) {
            if (!messages.size) return reject();
            break;
          }
          messages.set(e.id, m);
        }
        cursor = e.seq;
      }
      return { cursor, more: cursor < c.seq, messages: [...messages.values()] };
    }
    if (r.op === 'file' && r.file) {
      const f = r.file;
      if (f.op === 'put') return files.put(scope, { ...f, as: user });
      if (f.op === 'get') {
        const m = c.message(f.msg);
        if (!m || !eligible(m) || !m.files?.some((x) => x.id === f.id)) return reject();
        const file = findUpload(d.filesRoot, g.project, f.id, user);
        if (!file) return reject();
        if (f.offset === -1) return { name: file.name, size: file.size };
        return files.read(scope, f.id, f.offset, file);
      }
    }
    if (r.op === 'press' && r.id && typeof r.action === 'string' && typeof r.value === 'string') {
      const m = c.message(r.id);
      if (
        !m ||
        !eligible(m) ||
        !['cancel_turn', 'answer_q', 'submit_q'].includes(r.action) ||
        !shows(m.view, r.action, r.value)
      )
        return reject();
      // Approval cards look like questions too. Only the live agent question registry
      // excludes them, and a card in a different conversation cannot stand in for one.
      if (r.action !== 'cancel_turn') {
        const q = m.view?.kind === 'question' && d.engine.questions.get(m.view.qid);
        if (!q || q.done || q.approval || q.channel !== conv || q.ts !== m.id) return reject();
      }
      const action = d.core.actions[r.action];
      if (!action) return reject();
      return action(
        {
          id: r.action,
          value: r.value,
          actor: { tenant: d.cfg.org, user },
          where: { conv },
          msg: { conv, id: m.id },
          canDialog: false,
          ctx: { conv, user },
        },
        d.driver,
      ).then(() => true);
    }
    if (
      r.op !== 'post' ||
      typeof r.text !== 'string' ||
      r.text.length > 20000 ||
      r.text.trim().startsWith('/') ||
      !r.id ||
      !/^[a-f0-9-]{36}$/.test(r.id) ||
      (!r.text.trim() && !r.files?.length)
    )
      return reject();

    const id =
      'm' +
      createHash('sha256')
        .update(scope + r.id)
        .digest('hex')
        .slice(0, 32);
    const old = c.message(id);
    if (old) return old.text === r.text && old.thread===r.thread && (old.files?.length??0)===(r.files?.length??0) ? { id } : reject();
    const stored = files.take(scope, user, r.files ?? [], conv);
    const meta = stored.map(({ id, name, size }) => ({ id, name, size }));
    c.append({ t: 'post', id, ...(r.thread && {thread:r.thread}), by: { id: user, name: (g.owner?.person ?? 'Local')+' via ' + g.peer }, text: r.text, files: meta });
    if(room && !r.thread && r.text.trimStart().startsWith('!')) return {id};
    const thread=room ? r.thread??id : undefined;
    const key = keyFor(d.surface, d.cfg.org, d.cfg.org, thread ? `thread:${thread}` : `dm:${conv}:${project.slug}`);
    log.info(`personal turn ${id} from ${g.peer} on ${g.project}`);
    void d.engine
      .liveTurn(
        d.driver,
        conv,
        id,
        thread,
        key,
        project,
        r.text || 'Please examine the attached files.',
        stored.length ? { refs: stored.map(toRef), bearer: '' } : undefined,
        { asker: user, personalAccess: allowed },
      )
      .catch(() => d.driver.post({ conv }, { kind: 'text', text: 'Remote turn failed.' }))
      .catch(() => {});
    return { id };
  };
}
