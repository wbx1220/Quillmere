export function createMemberPanel({ root, api }) {
  root.innerHTML = `
    <form id="member-invite-form">
      <label for="member-name">协作者姓名与权限</label>
      <div class="member-controls"><input id="member-name" placeholder="协作者姓名" maxlength="60" required autocomplete="off">
        <select id="member-role" aria-label="新成员权限"><option value="editor">可编辑</option><option value="reviewer">可审阅</option><option value="viewer">只读</option></select>
        <button id="member-add" class="primary-button">创建邀请</button></div>
    </form>
    <div id="member-link-field" hidden><label for="member-link">专属邀请链接</label>
      <input id="member-link" readonly autocomplete="off" spellcheck="false"></div>
    <p id="member-help"></p>
    <section class="member-roster" aria-labelledby="member-list-title">
      <h3 id="member-list-title">项目协作者</h3><ul id="member-list"></ul>
    </section>
    <form id="member-owner-form">
      <label for="member-owner">我的显示姓名</label>
      <div class="member-controls"><input id="member-owner" maxlength="60" required autocomplete="off">
        <button class="secondary-button">保存姓名</button></div>
    </form><p id="member-status" role="status"></p>`;
  const find = selector => root.querySelector(selector);
  const list = find('#member-list'), field = find('#member-link');
  const linkField = find('#member-link-field'), status = find('#member-status');
  let endpoint, generation = 0, busy = false;

  function setBusy(value) {
    busy = value;
    for (const el of root.querySelectorAll('form button, form input, select, li button')) el.disabled = value;
  }
  function showLink(url) {
    field.value = url || '';
    linkField.hidden = !url;
  }
  function button(label, action) {
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'member-action'; el.textContent = label;
    el.dataset.action = action;
    return el;
  }
  function display(data) {
    find('#member-owner').value = data.owner.name;
    const rows = data.members.map(member => {
      const row = document.createElement('li');
      row.dataset.memberId = member.id;
      const name = button(member.name, 'rename');
      name.classList.add('member-name');
      name.title = member.name + ' · 更改姓名';
      name.setAttribute('aria-label', '更改' + member.name + '的姓名');
      name.onclick = () => {
        const rename = document.createElement('form'), input = document.createElement('input');
        input.value = member.name; input.maxLength = 60; input.required = true;
        input.setAttribute('aria-label', '成员姓名');
        const save = button('保存', 'save-name'), cancel = button('取消', 'cancel-name');
        save.type = 'submit';
        const finish = () => { rename.replaceWith(name); name.focus(); };
        cancel.onclick = finish;
        rename.onkeydown = event => {
          if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); finish(); }
        };
        rename.onsubmit = event => {
          event.preventDefault();
          void request('PATCH', member.id, { name: input.value }, '已更新成员姓名。');
        };
        rename.append(input, save, cancel); name.replaceWith(rename);
        input.focus(); input.select();
      };
      const role = find('#member-role').cloneNode(true);
      role.removeAttribute('id');
      role.value = member.role;
      role.setAttribute('aria-label', member.name + '的权限');
      role.onchange = () => void request('PATCH', member.id, { role: role.value }, '已更新权限。', () => { role.value = member.role; });
      const copy = button('复制链接', 'copy');
      copy.setAttribute('aria-label', '复制' + member.name + '的邀请链接');
      copy.onclick = async () => {
        showLink(member.url);
        try {
          await navigator.clipboard.writeText(member.url);
          status.textContent = '已复制' + member.name + '的邀请链接。';
        } catch {
          field.focus(); field.select(); status.textContent = '链接已选中，请按 Ctrl+C 或 ⌘C 复制。';
        }
      };
      const remove = button('撤销', 'revoke');
      remove.setAttribute('aria-label', '撤销' + member.name + '的邀请');
      remove.onclick = () => void request('DELETE', member.id, undefined, '已撤销' + member.name + '的访问权限。');
      row.append(name, role, copy, remove);
      return row;
    });
    list.replaceChildren(...rows);
    if (!data.members.some(member => member.url === field.value)) showLink('');
    find('#member-help').textContent = data.localOnly
      ? '当前邀请地址仅可在本机使用。每个链接对应一位成员，请单独发送。'
      : '同一局域网内，持有链接的人会以对应成员的姓名和权限加入。请将链接单独发给本人。';
  }
  async function request(method, id, values, successMessage, onFailure) {
    if (busy) return;
    const revision = generation;
    setBusy(true); status.textContent = '';
    try {
      const url = endpoint + '/members' + (id ? '?' + new URLSearchParams({ memberId: id }) : '');
      const data = await api(url, method, values);
      if (revision !== generation) return;
      display(data);
      if (method === 'POST') {
        showLink(data.members.at(-1).url);
        find('#member-name').value = '';
      }
      status.textContent = successMessage;
    } catch (error) {
      if (revision === generation) { onFailure?.(); status.textContent = error.message; }
    } finally {
      if (revision === generation) setBusy(false);
    }
  }
  find('#member-invite-form').onsubmit = event => {
    event.preventDefault();
    void request('POST', null, { name: find('#member-name').value, role: find('#member-role').value }, '已创建专属邀请链接。');
  };
  find('#member-owner-form').onsubmit = event => {
    event.preventDefault();
    void request('PATCH', 'owner', { name: find('#member-owner').value }, '已更新显示姓名。');
  };
  return {
    open(base) {
      generation++; endpoint = base; busy = false;
      list.replaceChildren(); showLink('');
      find('#member-owner').value = find('#member-name').value = '';
      find('#member-role').value = 'editor';
      return request('GET', null, undefined, '');
    },
  };
}
