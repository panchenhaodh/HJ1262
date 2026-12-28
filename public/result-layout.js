// 表式原件为 841.9 × 595.3 pt。坐标取各表实际分格线，原稿各列、各行并非等宽等高。
(() => {
  'use strict';
  const fixed = (n, places = 2) => Number.isFinite(n) ? n.toFixed(places) : '';
  const seatCode = (e, seat) => e.confirmations?.[seat]?.code || String(seat).padStart(2, '0') + ' 待确认';
  const amount = d => d <= 3000 ? (3000 / d) + ' mL' : (3000000 / d) + ' μL';
  const statusText = {review:'待复核', stopped:'已终止', paused:'已暂停', ready:'待发题', open:'进行中'};

  function sheet(form) {
    const items = [];
    function put(x, y, w, h, value, size = 9, align = 'center') {
      if (value != null && value !== '') items.push({x, y, w, h, text:String(value), size, align});
    }
    function erase(x, y, w, h) {
      items.push({x, y, w, h, white:true});
    }
    return {page:{form, items}, put, erase};
  }

  // 最后一级收齐时 tasks 仍保留同一批记录。从数据库读取后不能用对象引用去重。
  function actualSteps(e) {
    const steps = [...e.steps];
    const last = steps.at(-1);
    if (e.tasks?.length && Number.isSafeInteger(e.dilution) &&
        (e.openedAt || e.tasks.some(t => t.choice)) &&
        !(last?.run === e.run && last.dilution === e.dilution && last.round === e.round)) {
      steps.push(e);
    }
    return steps;
  }

  // 横向的两个小格分别记录样品所在袋号和本人回答。未提交时不补写判定。
  function vote(put, [left, middle, right], [top, split, bottom], task, ambient) {
    if (!task) return;
    put(left + 1, top, middle - left - 2, split - top, task.key, 10);
    if (!task.choice) return;
    const sign = ambient ? ({sure:'+', guess:'-'}[task.confidence] || '') : '';
    put(middle + 1, top, right - middle - 2, split - top, task.choice + sign, 10);
    if (typeof task.correct !== 'boolean' || (ambient && !sign)) return;
    const mark = !task.correct ? '×' : sign === '-' ? '△' : '○';
    put(left + 1, split, right - left - 2, bottom - split, mark, 10);
  }

  const airColumns = [[195.6,235.9,276.1], [276.1,317,358.6], [358.6,402.2,443.4],
                      [443.4,486.4,522.4], [522.4,563.9,599.8], [599.8,636.4,674.2]];
  const airRows = [[200.4,219.3,234.6], [234.6,254.8,271.5], [271.5,290.4,308.5],
                   [308.5,329.9,348.1], [348.1,368.3,385], [385,404.8,421.7]];

  function ambientSheets(e, info, steps) {
    const levels = new Map(e.levels.map(level => [level.dilution, {...level, rounds:[]}]));
    for (const step of steps) {
      const d = step.dilution;
      if (!levels.has(d)) levels.set(d, {dilution:d, rounds:[]});
      levels.get(d).rounds[step.round - 1] = step.tasks;
    }
    // 从后向前配对，确保实际参与插值的相邻两级始终同页。
    const ordered = [...levels.values()];
    const pairs = [];
    if (ordered.length % 2) pairs.push([ordered.shift()]);
    while (ordered.length) pairs.push(ordered.splice(0, 2));
    if (!pairs.length) pairs.push([]);

    return pairs.map((pair, index) => {
      const {page, put, erase} = sheet('JL072');
      const last = index === pairs.length - 1;
      const r = last && e.result?.status === 'done' ? e.result : null;
      put(207, 92, 333, 14, info.project, 11);
      put(605, 92, 104, 14, info.date, 11);
      put(200, 131.2, 470, 21.4, e.sample, 10.5);
      // 保留左栏表式的 A～F，依次对应工位 01～06。
      airRows.forEach(([top,,bottom], i) => put(96, top, 39, bottom - top, seatCode(e, i + 1), 8.5));

      // 覆盖原件固定的两级倍数、体积及不一定成立的 M 区间，保留格线及 a、b、c 填空线。
      erase(270, 158, 100, 16);
      erase(509, 158, 100, 16);
      erase(199, 435, 114, 12);
      erase(447, 435, 98, 12);
      pair.forEach((level, side) => {
        const d = level.dilution;
        const x = side ? 443.4 : 195.6;
        const w = side ? 230.8 : 247.8;
        const sub = last ? (side ? '₂' : '₁') : '';
        put(x + 4, 152.6, w - 8, 26.4, 't' + sub + ' = ' + d + '    注入量：' + amount(d), 10);
        level.rounds.forEach((tasks, round) => {
          for (const t of tasks) vote(put, airColumns[side * 3 + round], airRows[t.seat - 1], t, true);
        });
        const counts = side ? [464.6,491.8,518.4] : [216.7,243.9,270.6];
        [level.a, level.b, level.c].forEach((n, i) => put(counts[i], 422, 13, 11, n, 9));
        if (Number.isFinite(level.m)) {
          const relation = level.m > 0.58 ? ' > 0.58' : level.m < 0.58 ? ' < 0.58' : '';
          put(x + 5.4, 434.5, w - 10, 12.8, 'M' + sub + ' = ' + fixed(level.m) + relation, 9.5, 'left');
        }
      });

      // 首级终止没有 α、β；小于检出限时避免与表式预印的等号连写。
      if (Number.isFinite(r?.alpha)) put(217, 449, 43, 13, fixed(r.alpha), 10);
      if (Number.isFinite(r?.beta)) put(201, 462, 59, 13, 'β = ' + r.beta, 10, 'left');
      if (Number.isFinite(r?.value)) {
        erase(264, 451, 18, 15);
        put(266, 449, 62, 22, 'Y ' + (r.qualifier || '=') + ' ' + r.value, 10.5, 'left');
      }
      const notes = [e.type === 'fugitive' ? '无组织排放监控点' : '环境空气'];
      if (!last) notes.push('前级记录', '计算见末页');
      if (statusText[e.phase]) notes.push(statusText[e.phase]);
      if (e.result?.reason && ['review','stopped'].includes(e.phase)) {
        const chars = Array.from(e.result.reason);
        while (chars.length) notes.push(chars.splice(0, 9).join(''));
      }
      notes.forEach((line, i) => put(678, 146 + i * 13, 78, 13, line, 8.5, 'left'));
      put(653, 508, 23, 13, index + 1, 10);
      put(708, 508, 21, 13, pairs.length, 10);
      return page;
    });
  }

  const sourceColumns = [[183.4,212.6,237.4], [237.4,262.2,287.1], [287.1,311.9,336.9],
                         [336.9,361.4,386.4], [386.4,411.2,436.3], [436.3,460.9,485.9],
                         [485.9,510.8,535.6], [535.6,561.6,587.2], [587.2,611.2,636.9]];
  const sourceRows = [[185.2,198.7,212.2], [212.2,225.6,239.1], [239.1,252.6,267],
                      [267,283.7,297.7], [297.7,315.1,328.6], [328.6,345.3,358.8]];

  function comparisons(e, put, erase) {
    // 保留右栏原始说明，仅替换预印的 4 人临界值和两个勾选项。
    erase(685, 203, 78, 41);
    const tests = e.result?.tests || [];
    if (tests.length) {
      put(684, 186, 101, 12, 't 临界值 = ' + fixed(tests[0].critical, 3), 9);
      tests.forEach((test, i) => {
        const label = test.pair.join('与') + '  ';
        const detail = test.pass == null ? 't 无法计算' :
          't=' + fixed(test.t, 4) + (test.pass ? ' 无显著差异' : ' 存在显著差异');
        put(684, 198 + i * 12, 101, 12, label + detail, 8.5);
      });
    }
    const selected = e.result?.selected;
    put(684, 234, 101, 11, selected ? '选用第 ' + selected.join('、') + ' 次实验' : statusText[e.phase], 8.5);
  }

  function sourceSheets(e, info, steps) {
    const chunks = [];
    for (let run = 1; run <= e.run; run++) {
      const group = steps.filter(s => s.run === run);
      if (!group.length && run > 1) continue;
      for (let offset = 0; offset < Math.max(1, group.length); offset += 9) {
        chunks.push({run, offset, columns:group.slice(offset, offset + 9), end:offset + 9 >= group.length});
      }
    }
    return chunks.map(({run, offset, columns, end}, index) => {
      const {page, put, erase} = sheet('JL071');
      const [year, month, day] = info.date.split('-');
      put(183, 92, 343, 14, info.project, 11);
      put(611, 92, 38, 14, year, 11);
      put(665, 92, 35, 14, month, 11);
      put(713, 92, 41, 14, day, 11);
      put(186, 108.8, 297, 20, '环境空气和废气 臭气的测定 三点比较式臭袋法 HJ 1262—2022', 10);
      if (info.temperature !== '' && info.temperature != null) put(563, 108.8, 72, 20, info.temperature + ' ℃', 10);
      if (info.humidity !== '' && info.humidity != null) put(683, 108.8, 102, 20, info.humidity + ' %', 10);
      put(186, 128.8, 488, 16, e.sample, 10);
      const range = columns.length ? '  第 ' + (offset + 1) + '～' + (offset + columns.length) + ' 级' : '';
      put(676, 128.8, 108, 16, '第 ' + run + ' 次实验' + range, 8.5);
      // 原件第一行内有预填姓名。清除后只填写本人确认的代号，绝不代签。
      erase(72, 191, 33, 15);
      const thresholds = e.groups[run - 1] || (run === e.run ? e.thresholds : null);
      for (let i = 0; i < e.count; i++) {
        const [top,,bottom] = sourceRows[i];
        put(70.5, top, 36, bottom - top, seatCode(e, i + 1), 8.5);
        if (end) put(638, top, 42, bottom - top, fixed(thresholds?.[i]), 10);
      }
      sourceColumns.forEach(([left,,right], i) => {
        const step = columns[i];
        const x = left + 2, w = right - left - 4;
        // 三行独立遮盖，不能破坏两道横线。未实际使用的梯度留空。
        erase(x, 146, w, 11.3);
        erase(x, 159.3, w, 11.5);
        erase(x, 172.8, w, 11.4);
        if (!step) return;
        put(x, 144.8, w, 13.5, step.dilution, 9.5);
        put(x, 158.3, w, 13.5, fixed(Math.log10(step.dilution)), 9.5);
        put(x, 171.8, w, 13.4, amount(step.dilution), 9.5);
        for (const t of step.tasks) vote(put, sourceColumns[i], sourceRows[t.seat - 1], t, false);
      });
      comparisons(e, put, erase);
      if (end) put(202, 417.6, 35, 13.5, fixed(e.stats[run - 1]?.mean), 10);
      if (e.k != null) put(244, 417.6, 150, 13.5, '预稀释倍数 K = ' + e.k, 9);
      if (e.k > 1) put(417, 432, 34, 13, '× K', 10, 'left');
      const result = e.result;
      if (result?.status === 'done') {
        put(405, 417.6, 180, 13.5, '选用两组平均阈值 X = ' + fixed(result.mean), 9);
        erase(245, 446, 18, 16);
        put(186, 432, 135, 40, 'Y = ' + result.value, 11);
      } else if (result?.reason && ['review','stopped'].includes(e.phase)) {
        const chars = Array.from(result.reason);
        put(399, 418, 384, 12, chars.splice(0, 40).join(''), 9, 'left');
        // 较长的终止说明续写在公式与释义之间的空档内，最多 120 字。
        const perLine = chars.length <= 60 ? 15 : 20;
        const h = perLine === 15 ? 10 : 6.6;
        for (let i = 0; chars.length; i++) {
          put(460, 432 + i * h, 138, h, chars.splice(0, perLine).join(''), h * 0.9, 'left');
        }
      }
      put(674, 504, 28, 13, index + 1, 10);
      put(737, 504, 28, 13, chunks.length, 10);
      return page;
    });
  }

  window.resultPages = function (e) {
    const info = window.recordPrint.info(e);
    const steps = actualSteps(e);
    return e.type === 'source' ? sourceSheets(e, info, steps) : ambientSheets(e, info, steps);
  };
})();
