import {rawOffset, displayOffset} from './collab-client.js';
import {textGeometry} from './source-layout.js';

const roleNames = {owner:'发起人', editor:'可编辑', reviewer:'可审阅', viewer:'只读'};

function memberColor(id) {
  let hash = 0;
  for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return 'hsl(' + hash % 360 + ' 64% 32%)';
}

function drawRoster(roster, peers, isSelf) {
  const members = new Map();
  for (const peer of peers) {
    const member = peer.member;
    const self = isSelf(peer) || members.get(member.id)?.self;
    members.set(member.id, {member, self});
  }
  const list = document.createDocumentFragment();
  for (const {member, self} of members.values()) {
    const item = document.createElement('li');
    item.style.setProperty('--peer-color', memberColor(member.id));
    const name = document.createElement('span');
    name.textContent = member.name + (self ? '（你）' : '');
    const role = document.createElement('small');
    role.textContent = roleNames[member.role];
    item.append(name, role);
    list.append(item);
  }
  roster.querySelector('ul').replaceChildren(list);
  roster.querySelector('summary').textContent = '在线成员 ' + members.size;
  roster.hidden = !members.size;
}

// The highlighted code and the textarea have identical typography, tab stops
// and scrolling. A DOM Range measures the actual shaped glyphs, including CJK.
function cursorPoints(positions, source) {
  const points = new Map();
  const geometry = textGeometry();
  if (!geometry) return points;
  for (const pos of new Set(positions)) {
    const point = geometry.point(pos);
    const x = point.x - source.scrollLeft, y = point.y - source.scrollTop, lineHeight = point.lineHeight;
    if (y + lineHeight <= 0 || y >= source.clientHeight) continue;
    if (x >= -1 && x < source.clientWidth) points.set(pos, {x, y, lineHeight});
  }
  return points;
}

export function createCursors({source, roster, getFile, getSession, getMemberId, send}) {
  const layer = document.createElement('div');
  layer.className = 'remote-cursors';
  layer.setAttribute('aria-hidden','true');
  source.after(layer);
  let peers = [], status = 'connecting', stopped = false, frame, timer, sending = false;
  let lastSent, generation = 0, rosterKey = '';
  const isSelf = peer => peer.clientId === getSession()?.id && peer.member.id === getMemberId();

  function draw() {
    frame = null;
    if (stopped) return;
    const session = getSession(), file = getFile();
    const visible = [];
    if (status === 'online' && file && !file.composing && source.clientWidth) {
      for (const peer of peers) {
        if (isSelf(peer) || peer.cursor?.path !== file.path) continue;
        const raw = session?.cursorOffset(file, peer.cursor);
        if (Number.isSafeInteger(raw) && raw >= 0 && raw <= file.content.length) {
          visible.push({peer, pos:displayOffset(file.content, raw)});
        }
      }
    }
    const contents = document.createDocumentFragment();
    if (visible.length) {
      const points = cursorPoints(visible.map(v => v.pos), source);
      for (const {peer, pos} of visible) {
        const point = points.get(pos);
        if (!point) continue;
        const mark = document.createElement('div');
        mark.className = 'remote-caret';
        mark.dataset.clientId = peer.clientId;
        mark.dataset.offset = String(pos);
        mark.style.setProperty('--peer-color',memberColor(peer.member.id));
        mark.style.left = point.x + 'px';
        mark.style.top = point.y + 'px';
        mark.style.height = point.lineHeight + 'px';
        const name = document.createElement('span');
        name.textContent = peer.member.name;
        if (point.y < 15) name.classList.add('below');
        if (point.x > source.clientWidth * .65) name.classList.add('align-end');
        mark.append(name); contents.append(mark);
      }
    }
    layer.replaceChildren(contents);
  }

  function queueSend(delay = 85) {
    if (!timer && !stopped && !sending && status === 'online' && peers.length > 1) {
      timer = setTimeout(publish, delay);
    }
  }
  async function publish() {
    timer = null;
    const session = getSession(), file = getFile();
    if (stopped || !session || status !== 'online' || peers.length < 2) return;
    const version = file && session.cursorVersion(file);
    let cursor = null;
    if (version) {
      const head = source.selectionDirection === 'backward' ? source.selectionStart : source.selectionEnd;
      cursor = {path:file.path, ...version, offset:rawOffset(file.content, head)};
    } else if (file && (!lastSent || lastSent.path === file.path)) {
      // Do not advertise a position in a draft while its underlying edit is in flight.
      return;
    }
    if (lastSent !== undefined && lastSent?.path === cursor?.path && lastSent?.offset === cursor?.offset &&
        lastSent?.epoch === cursor?.epoch && lastSent?.revision === cursor?.revision) return;
    const attempt = generation;
    sending = true;
    let retryDelay = 85;
    try {
      await send({clientId:session.id, cursor});
      if (generation === attempt) lastSent = cursor;
    } catch { retryDelay = 900; }
    finally { sending = false; queueSend(retryDelay); }
  }
  function refresh() {
    if (stopped) return;
    if (!frame) frame = requestAnimationFrame(draw);
    queueSend();
  }
  function clear() {
    peers = []; rosterKey = ''; roster.hidden = true; roster.open = false;
    roster.querySelector('ul').replaceChildren(); layer.replaceChildren();
    generation++; lastSent = undefined;
  }
  const resize = new ResizeObserver(refresh);
  resize.observe(source);
  source.addEventListener('scroll',refresh,{passive:true});
  document.fonts?.addEventListener('loadingdone',refresh);
  return {
    refresh,
    connection(next) {
      if (status !== next) { status = next; if (next !== 'online') clear(); }
      refresh();
    },
    presence(data) {
      if (stopped) return;
      peers = data.peers || [];
      const key = JSON.stringify(peers.map(p => [p.clientId,p.member.id,p.member.name,p.member.role]));
      if (key !== rosterKey) {
        rosterKey = key;
        drawRoster(roster, peers, isSelf);
      }
      refresh();
    },
    close() {
      stopped = true; clear();
      cancelAnimationFrame(frame); clearTimeout(timer); resize.disconnect();
      source.removeEventListener('scroll',refresh);
      document.fonts?.removeEventListener('loadingdone',refresh);
      layer.remove();
    },
  };
}
