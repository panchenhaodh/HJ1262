(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('answer');
  const personalForm = $('personalForm');
  const nameSelect = $('personalName');
  const dialog = $('confirm');
  const gateway = /^\/seat\/[1-6]\/$/.test(location.pathname);
  const httpTrial = gateway && location.origin === 'http://hj1262.lab.example:64443';
  $('logout').hidden = !gateway || (location.protocol === 'http:' && !httpTrial);
  $('httpNotice').hidden = !httpTrial;
  if (window.self !== window.top || new URLSearchParams(location.search).get('compact') === '1') {
    document.documentElement.classList.add('compact');
    $('name').replaceWith($('network'));
  }
  const states = {
    idle: ['等待实验开始', '请留在此页，判定师发放任务后会自动更新。', 'clock'],
    waiting: ['等待下一组气袋', '请等待判定师发放气袋，任务会自动显示。', 'clock'],
    paused: ['实验已暂停', '请保留当前气袋，等待判定师处理。', 'pause'],
    submitted: ['答案已提交', '请等待下一组任务，无需重复提交。', 'check'],
    finished: ['本场实验已结束', '感谢参与。请按判定师的指引交回气袋。', 'check'],
    excluded: ['本场无任务', '当前工位未参与本场实验，请核对工位号。', 'pause'],
    issue: ['异常已上报', '已通知判定师，请等待更换气袋。', 'report']
  };
  const confidenceText = { sure: '肯定', guess: '猜测' };
  let state = null;
  let version = 0;
  let connected = false;
  let syncing = false;
  let sending = false;
  let submission = null;
  let events = null;
  let retry = null;
  let personalKey = '';
  let roster = [];
  let selectedMember = null;
  const streaming = () => events && events.readyState === EventSource.OPEN;

  function notice(text = '') {
    $('notice').hidden = !text;
    $('notice').textContent = text;
  }

  function personalError(text = '') {
    $('personalError').hidden = !text;
    $('personalError').textContent = text;
  }

  function recordTime(value, withDate = false) {
    if (/^\d{2}:\d{2}:\d{2}$/.test(value)) return value;
    const date = new Date(value);
    if (!value || isNaN(date.getTime())) return '—';
    const time = date.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    return withDate ? date.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) + ' ' + time : time;
  }

  function personalRecord() {
    const record = state?.personal;
    return state?.status === 'finished' && record?.id && record.seat === state.seat &&
      record.entries?.length ? record : null;
  }

  function selectMember(member) {
    selectedMember = member || null;
    nameSelect.value = member?.id ?? '';
    $('personalCode').value = member?.code ?? '';
    $('personalCheck').checked = false;
  }

  function renderRoster(record, reset) {
    const members = record && !record.confirmation && Array.isArray(record.roster) ? record.roster : [];
    if (!reset && JSON.stringify(members) === JSON.stringify(roster)) return;
    roster = members;
    const counts = new Map();
    for (const { name } of roster) counts.set(name, (counts.get(name) || 0) + 1);
    nameSelect.textContent = '';
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = roster.length ? '请选择本人姓名' : '暂无可选人员';
    nameSelect.append(blank);
    for (const { id, name, code } of roster) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = counts.get(name) > 1 ? name + ' · ' + code : name;
      nameSelect.append(option);
    }
    // Other seats may sign between polls. Keep a checked identity only if it still matches exactly.
    const previous = !reset && selectedMember;
    const same = previous && roster.find(m => m.id === previous.id && m.name === previous.name && m.code === previous.code);
    if (same) {
      selectedMember = same;
      nameSelect.value = same.id;
    } else {
      selectMember(null);
      if (previous) personalError('所选人员已变更或不可用，请重新选择并核对。');
    }
  }

  function renderPersonal() {
    const record = personalRecord();
    // Polls, reconnects and pushes may carry a fresh copy of the same record.
    const key = record ? JSON.stringify([record.id, record.seat, record.project, record.date,
      record.phase, record.entries, record.confirmation]) : '';
    if (key === personalKey) return renderRoster(record, false);
    const previousKey = personalKey;
    personalKey = key;
    personalForm.reset();
    personalError();
    renderRoster(record, true);
    $('personal').hidden = !record;
    $('standby').classList.toggle('has-personal', !!record);
    $('personalRows').textContent = '';
    $('personalSigner').textContent = '';
    $('personalTime').textContent = '';
    $('personalProject').textContent = '';
    if (!record) return;

    const { entries, confirmation } = record;
    $('personalProject').textContent = record.project ? '项目名称　' + record.project : '未填写项目名称';
    $('personalDate').textContent = record.date;
    $('personalCount').textContent = '共 ' + entries.length + ' 组';
    $('personalLegend').hidden = !entries.some(entry => entry.confidence);
    for (const entry of entries) {
      const row = document.createElement('tr');
      const mark = entry.confidence === 'sure' ? '+' : entry.confidence === 'guess' ? '-' : '';
      for (const value of [entry.blind, entry.choice + mark, recordTime(entry.submittedAt)]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        row.append(cell);
      }
      $('personalRows').append(row);
    }
    $('personalStatus').textContent = confirmation ? '本人已确认' : '待本人确认';
    $('personalStatus').dataset.signed = String(!!confirmation);
    personalForm.hidden = !!confirmation;
    $('personalSigned').hidden = !confirmation;
    if (confirmation) {
      $('personalSigner').textContent = confirmation.name + ' · ' + confirmation.code;
      $('personalTime').textContent = recordTime(confirmation.at, true);
    } else if (previousKey) {
      personalError('记录已更新，请重新核对后确认。');
    }
  }

  function canConfirm() {
    const record = personalRecord();
    return connected && !sending && !!record && !record.confirmation && $('personalCheck').checked &&
      !!selectedMember && nameSelect.value === String(selectedMember.id) &&
      $('personalCode').value === selectedMember.code;
  }

  function updateButtons() {
    const enabled = connected && !sending && state?.status === 'open';
    $('submit').disabled = !enabled || !form.elements.choice.value ||
      (state.needsConfidence && !form.elements.confidence.value);
    $('submit').textContent = sending ? '正在提交…' : '提交答案';
    $('issue').disabled = !enabled;
    $('send').disabled = !enabled || (submission?.kind === 'issue' && !$('reason').value);
    $('sync').disabled = syncing || sending;
    $('sync').querySelector('span').textContent = syncing ? '同步中…' : '重新同步';
    for (const input of form.querySelectorAll('input')) input.disabled = sending;
    nameSelect.disabled = sending || !roster.length;
    $('personalCheck').disabled = sending || !selectedMember;
    $('confirmPersonal').disabled = !canConfirm();
    $('confirmPersonal').textContent = sending ? '正在确认…' : '确认本人记录';
    const hint = !connected ? '请等待工位重新连接。' :
      sending || personalForm.hidden ? '' :
      !roster.length ? '暂无可选人员，请联系判定师核对名单。' :
      !selectedMember ? '请选择本人姓名。若找不到本人，请联系判定师。' :
      !$('personalCheck').checked ? '核对无误后，勾选上方确认框。' : '';
    if ($('personalHint').textContent !== hint) $('personalHint').textContent = hint;
    $('personalHint').hidden = !hint;
  }

  function connection(ok) {
    connected = ok;
    $('network').dataset.ok = String(ok);
    $('network').textContent = ok ? '已连接' : '正在重连';
    if (!ok) {
      dialog.close();
      notice('连接中断，正在重新核对任务和提交状态。');
    }
    updateButtons();
  }

  function render(snapshot) {
    version++;
    const changed = snapshot.taskId !== state?.taskId || snapshot.status !== state?.status;
    if (!connected || changed) notice();
    if (changed) {
      dialog.close();
      form.reset();
      submission = null;
    }
    state = snapshot;
    const seat = String(state.seat).padStart(2, '0');
    document.title = seat + ' 号工位 · 嗅辨实验室';
    $('seat').textContent = seat;
    if ($('name')) $('name').textContent = state.name;
    $('group').hidden = !state.blind;
    $('blind').textContent = state.blind || '';
    const open = state.status === 'open';
    form.hidden = !open;
    $('standby').hidden = open;
    $('certainty').hidden = $('certainty').disabled = !state.needsConfidence;
    if (!open) {
      const [title, message, icon] = states[state.status];
      $('statusTitle').textContent = state.personal?.phase === 'stopped' ? '本场实验已终止' : title;
      $('statusDetail').textContent = state.personal && !state.personal.entries?.length
        ? '本场没有您的嗅辨记录，无需确认。' : message;
      $('statusIcon').setAttribute('href', '#' + icon);
      $('standby').dataset.tone = ['paused', 'issue'].includes(state.status) ? 'warning' : 'normal';
      $('received').hidden = !state.receipt;
      $('receipt').textContent = state.receipt || '';
    }
    renderPersonal();
    connection(true);
  }

  async function request(path, data) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const options = { cache: 'no-store', signal: controller.signal };
      if (data) {
        options.method = 'POST';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(data);
      }
      const response = await fetch('./api/' + path, options);
      if (response.status === 401) {
        location.reload();
        throw new Error('登录已失效');
      }
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(result.error), { server: true });
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function sync(background = false) {
    if (syncing || sending) return;
    syncing = true;
    if (background !== true) updateButtons();
    const start = version;
    try {
      const snapshot = await request('state');
      // A push during this request already contains a newer state.
      if (version === start && !sending && (!gateway || !connected ||
        JSON.stringify(snapshot) !== JSON.stringify(state))) render(snapshot);
    } catch {
      if (version === start && !sending) connection(false);
    } finally {
      syncing = false;
      updateButtons();
      if (!connected || !streaming()) retrySync();
    }
  }

  function retrySync() {
    if (retry) return;
    retry = setTimeout(() => { retry = null; sync(gateway); }, gateway ? 1500 : 3000);
  }

  function confirmAction(kind) {
    if (!connected || sending || state?.status !== 'open') return;
    const reporting = kind === 'issue';
    const choice = form.elements.choice.value;
    const confidence = state.needsConfidence ? form.elements.confidence.value : null;
    const selection = choice + ' 袋' + (confidence ? ' · ' + confidenceText[confidence] : '');
    submission = { kind, taskId: state.taskId, choice, confidence };
    $('confirmTitle').textContent = reporting ? '报告气袋异常' : '确认选择 ' + selection + '？';
    $('confirmNote').textContent = '气袋组 ' + state.blind + (reporting
      ? ' 将暂停作答，等待判定师处理。' : ' 提交后无法自行更改，请再次核对。');
    $('reason').hidden = !reporting;
    $('reason').value = '';
    $('send').textContent = reporting ? '确认上报' : '确认提交';
    $('cancel').textContent = reporting ? '取消' : '返回修改';
    updateButtons();
    dialog.showModal();
  }

  async function send() {
    if (sending || !connected || state?.status !== 'open' || submission?.taskId !== state.taskId) return;
    const { kind, taskId, choice, confidence } = submission;
    const data = kind === 'issue'
      ? { taskId, reason: $('reason').value }
      : { taskId, choice, confidence };
    dialog.close();
    sending = true;
    notice();
    updateButtons();
    const start = version;
    try {
      const result = await request(kind, data);
      if (version === start || (state.taskId === taskId && state.status === 'open')) render(result);
      // The last participant may transition directly to the next waiting state.
      if (kind === 'vote' && ['waiting', 'finished'].includes(state.status) && !state.receipt) {
        $('statusDetail').textContent = '答案已提交。' + states[state.status][1];
      }
    } catch (error) {
      if (state.taskId === taskId && state.status === 'open') {
        connection(false);
        notice(error.server ? error.message : '提交待确认，正在核对服务器回执，请勿重复提交。');
      }
    } finally {
      sending = false;
      updateButtons();
      if (!connected || !streaming()) sync();
    }
  }

  nameSelect.addEventListener('change', () => {
    selectMember(roster.find(m => String(m.id) === nameSelect.value));
    personalError();
    updateButtons();
  });
  $('personalCheck').addEventListener('change', updateButtons);
  personalForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!canConfirm()) return;
    const { id, project, date } = state.personal;
    const key = personalKey;
    const { id: memberId, name, code } = selectedMember;
    sending = true;
    personalError();
    updateButtons();
    try {
      const snapshot = await request('confirm', { id, project, date, memberId, name, code });
      // A live update may have already confirmed this record or started a new experiment.
      if (personalKey === key) render(snapshot);
    } catch (error) {
      if (personalKey === key && selectedMember?.id === memberId) {
        if (!error.server) connection(false);
        personalError(error.server ? error.message : '未收到确认回执。重连后若仍待确认，请重新提交。');
      }
    } finally {
      sending = false;
      updateButtons();
      sync();
    }
  });

  form.addEventListener('change', updateButtons);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!$('submit').disabled) confirmAction('vote');
  });
  $('issue').addEventListener('click', () => confirmAction('issue'));
  $('reason').addEventListener('change', updateButtons);
  $('cancel').addEventListener('click', () => dialog.close());
  $('send').addEventListener('click', send);
  $('sync').addEventListener('click', sync);
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => { connection(false); retrySync(); });
  window.addEventListener('pageshow', event => { if (event.persisted) sync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

  // Six same-origin frames would otherwise exhaust an HTTP/1.1 connection pool.
  if (!gateway && typeof EventSource !== 'undefined') {
    events = new EventSource('./api/events');
    events.onmessage = event => render(JSON.parse(event.data));
    events.onerror = () => { connection(false); retrySync(); };
  }
  sync();
})();
