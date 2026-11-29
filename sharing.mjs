import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { roster } from './presence.mjs';

const defaultOwner = '项目发起人';
const tokenPattern = /^[\w-]{43}$/;
const validToken = token => typeof token === 'string' && tokenPattern.test(token);
const invalid = (message, status = 400) => Object.assign(new Error(message), { status });

function memberName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 60 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw invalid('请填写 1 到 60 个字符的协作者姓名。');
  }
  return value.trim();
}

function memberRole(value) {
  if (!['editor', 'reviewer', 'viewer'].includes(value)) throw invalid('请选择编辑、审阅或只读权限。');
  return value;
}

const identity = ({ id, name, role }) => ({ id, name, role });
const ownerIdentity = book => ({ id: 'owner', name: book.ownerName, role: 'owner' });
const emptyBook = () => ({ version: 2, ownerName: defaultOwner, members: [] });

export function readMembership(stored) {
  if (stored?.version !== 2 && validToken(stored?.token)) {
    return { ...emptyBook(), members: [{ id: 'legacy', name: '旧版共享链接', role: 'editor', token: stored.token }] };
  }
  if (stored?.version !== 2 || !Array.isArray(stored.members)) throw invalid('成员数据格式无效。');
  const ids = new Set(['owner']), tokens = new Set();
  const members = stored.members.map(m => {
    if (!m || typeof m.id !== 'string' || !/^[\w-]{1,64}$/.test(m.id) || ids.has(m.id) ||
        !validToken(m.token) || tokens.has(m.token)) throw invalid('成员数据无效。');
    ids.add(m.id); tokens.add(m.token);
    return { id: m.id, name: memberName(m.name), role: memberRole(m.role), token: m.token };
  });
  return { version: 2, ownerName: memberName(stored.ownerName), members };
}

export function changeMembership(book, method, id, fields) {
  const next = structuredClone(book);
  if (method === 'POST') {
    if (id && id !== 'legacy') throw invalid('创建成员时无需指定 ID。');
    next.members.push({ id: id ?? randomUUID(), name: memberName(fields?.name), role: memberRole(fields?.role),
      token: randomBytes(32).toString('base64url') });
    return next;
  }
  if (id === 'owner') {
    if (method !== 'PATCH' || fields?.role !== undefined) throw invalid('发起人的权限固定。');
    next.ownerName = memberName(fields?.name);
    return next;
  }
  const index = next.members.findIndex(m => m.id === id);
  if (index < 0) throw invalid('找不到这位协作者。', 404);
  if (method === 'DELETE') next.members.splice(index, 1);
  else if (method === 'PATCH') {
    if (fields?.name !== undefined) next.members[index].name = memberName(fields.name);
    if (fields?.role !== undefined) next.members[index].role = memberRole(fields.role);
  } else throw invalid('不支持此方法。', 405);
  return next;
}

function lanAddress() {
  const configured = process.env.MOYE_SHARE_HOST;
  if (configured) {
    if (!isIPv4(configured) || configured === '0.0.0.0') throw new Error('MOYE_SHARE_HOST 需为本机网卡的具体 IPv4 地址。');
    return configured;
  }
  const choices = Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries || []).filter(entry => entry.family === 'IPv4' && !entry.internal &&
      /^(10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address))
      .map(entry => ({ address: entry.address, virtual: /virtual|vethernet|docker|wsl|vmware|vbox/i.test(name) })));
  choices.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  return choices[0]?.address || '127.0.0.1';
}

// The guest listener has its own routing boundary, even when bound to loopback.
export class ProjectSharing {
  books = new Map();
  rooms = new Map();
  origin = null;
  listener = null;
  starting = null;

  constructor(handleGuest, port) {
    this.handleGuest = handleGuest;
    this.port = Number(process.env.MOYE_SHARE_PORT ?? (port ? 4318 : 0));
  }

  async listen() {
    if (this.starting) return this.starting;
    if (this.listener) return;
    const address = lanAddress();
    if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65535) throw new Error('MOYE_SHARE_PORT 无效。');
    this.starting = new Promise((resolve, reject) => {
      const listener = createServer(this.handleGuest);
      listener.once('error', reject);
      listener.listen(this.port, address, () => {
        listener.removeListener('error', reject);
        listener.on('error', error => console.error('协作监听失败', error.code));
        this.listener = listener;
        this.origin = new URL('http://' + address + ':' + listener.address().port);
        resolve();
      });
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  book(id) { return this.books.get(id) ?? emptyBook(); }

  hasMembers(id) { return this.book(id).members.length > 0; }

  get needsListener() {
    return Array.from(this.books.values()).some(book => book.members.length > 0);
  }

  member(id, token) {
    const book = this.book(id);
    if (token === undefined) return ownerIdentity(book);
    if (!validToken(token)) return null;
    const provided = Buffer.from(token);
    const member = book.members.find(m => timingSafeEqual(Buffer.from(m.token), provided));
    return member ? identity(member) : null;
  }

  info(id) {
    const book = this.book(id);
    const members = book.members.map(m => ({ ...identity(m), url: this.origin && this.origin.origin + '/#join=' + id + '.' + m.token }));
    return { owner: ownerIdentity(book), members, url: members.find(m => m.id === 'legacy')?.url ?? null,
      localOnly: this.origin?.hostname === '127.0.0.1' };
  }

  replace(id, book) {
    this.books.set(id, book);
    const room = this.rooms.get(id);
    for (const client of room || []) {
      const member = client.member.role === 'owner' ? ownerIdentity(book) : book.members.find(m => m.id === client.member.id);
      if (!member) {
        room.delete(client);
        this.send(client, 'revoked', {});
        client.res.end();
      } else if (client.member.name !== member.name || client.member.role !== member.role) {
        client.member = identity(member);
        this.send(client, 'access', { me: client.member });
      }
    }
    this.publishPresence(id);
    this.closeIfIdle();
  }

  closeIfIdle() {
    if (!this.needsListener && this.listener) {
      this.listener.close();
      this.listener = null;
      this.origin = null;
    }
  }

  send(client, event, value) {
    if (client.res.destroyed || client.res.writableEnded) return;
    // An interrupted/slow stream can reconnect and catch up from its document revision.
    if (client.res.writableLength > 512 * 1024) { client.res.destroy(); return; }
    client.res.write('event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n');
  }

  publish(id, event, value) {
    for (const client of this.rooms.get(id) || []) this.send(client, event, value);
  }

  publishPresence(id) {
    const room = this.rooms.get(id);
    if (room?.size) this.publish(id, 'presence', roster(room));
  }

  subscribe(id, clientId, member, res) {
    if (!clientId || clientId.length > 100 || !/^[\w-]+$/.test(clientId)) {
      throw Object.assign(new Error('无效的协作会话。'), { status: 400 });
    }
    const room = this.rooms.get(id) || new Set();
    this.rooms.set(id, room);
    const client = { res, member, clientId, cursor: null };
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no' });
    room.add(client);
    const heartbeat = setInterval(() => this.send(client, 'heartbeat', {}), 20000);
    heartbeat.unref();
    res.once('close', () => {
      clearInterval(heartbeat);
      room.delete(client);
      if (!room.size && room === this.rooms.get(id)) this.rooms.delete(id);
      else this.publishPresence(id);
    });
    this.send(client, 'sync', { me: member });
    this.publishPresence(id);
  }
}
