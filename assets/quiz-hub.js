/**
 * quiz-hub.js
 * 《软件设计与体系结构》复习站 v2 共享测验与进度引擎（纯原生 JS，零外部依赖）
 * 统一 localStorage 前缀：sa_review_v2_
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuizHub = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PREFIX = 'sa_review_v2_';

  function getStore(storage) {
    if (storage) return storage;
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (_) {}
    const mem = new Map();
    return {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
  }

  function readJson(storage, key, fallback) {
    try {
      const raw = getStore(storage).getItem(PREFIX + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(storage, key, val) {
    try {
      getStore(storage).setItem(PREFIX + key, JSON.stringify(val));
    } catch (_) {}
  }

  // 1) 章节已读打卡
  function markChapterRead(chapterId, read = true, storage) {
    const map = readJson(storage, 'chapters_read', {});
    if (read) map[chapterId] = { read: true, at: Date.now() };
    else delete map[chapterId];
    writeJson(storage, 'chapters_read', map);
    return map;
  }

  function getReadChapters(storage) {
    return readJson(storage, 'chapters_read', {});
  }

  // 2) 客观题判分（single / tf / multi 全匹配）
  function gradeObjective(q, userAnswer) {
    if (!q) return { correct: false, status: 'wrong' };
    if (q.type === 'multi') {
      const expected = Array.isArray(q.answer) ? [...q.answer].map(String).sort() : [];
      const actual = Array.isArray(userAnswer) ? [...new Set(userAnswer.map(String))].sort() : [];
      const ok = expected.length > 0 && expected.length === actual.length && expected.every((v, i) => v === actual[i]);
      return { correct: ok, status: ok ? 'correct' : 'wrong' };
    }
    const exp = String(q.answer ?? '').trim().toUpperCase();
    const act = String(userAnswer ?? '').trim().toUpperCase();
    const ok = Boolean(exp) && exp === act;
    return { correct: ok, status: ok ? 'correct' : 'wrong' };
  }

  // 3) 错题本读写与消错（存完整题目快照）
  function getWrongBook(storage) {
    return readJson(storage, 'wrongbook', {});
  }

  function addWrongSnapshot(q, userAnswer, reason = '', storage) {
    if (!q || !q.id) return getWrongBook(storage);
    const book = getWrongBook(storage);
    book[q.id] = {
      ...q,
      lastUserAnswer: userAnswer,
      lastReason: reason || q.lastReason || '',
      updatedAt: Date.now(),
    };
    writeJson(storage, 'wrongbook', book);
    return book;
  }

  function removeWrongById(id, storage) {
    const book = getWrongBook(storage);
    if (book[id]) {
      delete book[id];
      writeJson(storage, 'wrongbook', book);
    }
    return book;
  }

  function clearWrongBook(storage) {
    writeJson(storage, 'wrongbook', {});
    return {};
  }

  // 4) 测验/模考成绩记录与按讲次薄弱率统计
  function saveQuizResult(quizId, summary, storage) {
    const all = readJson(storage, 'quiz_scores', {});
    all[quizId] = { ...summary, at: Date.now() };
    writeJson(storage, 'quiz_scores', all);
    return all;
  }

  function getQuizScores(storage) {
    return readJson(storage, 'quiz_scores', {});
  }

  function computeWeaknessByLecture(questions, resultsById) {
    const stats = {};
    for (const q of questions) {
      const lec = q.lecture || '综合';
      if (!stats[lec]) stats[lec] = { total: 0, wrong: 0 };
      stats[lec].total += 1;
      const r = resultsById[q.id];
      if (!r || !r.correct) stats[lec].wrong += 1;
    }
    return Object.entries(stats)
      .map(([lecture, s]) => ({
        lecture,
        total: s.total,
        wrong: s.wrong,
        wrongRate: s.total ? Math.round((s.wrong / s.total) * 100) : 0,
      }))
      .sort((a, b) => b.wrongRate - a.wrongRate);
  }

  // 5) 浏览器端 DOM 渲染器
  function mountQuiz({
    containerId = 'quiz-root',
    quizId = 'default',
    questions = [],
    mode = 'practice', // 'practice' | 'exam'
    durationMinutes = 30,
    onComplete = null,
  }) {
    if (typeof document === 'undefined') return null;
    const rootEl = document.getElementById(containerId);
    if (!rootEl) return null;

    const answers = {};
    const shortRatings = {}; // id -> 'mastered' | 'partial' | 'miss'
    let submitted = false;
    let timerId = null;
    let remainSec = Math.max(1, Number(durationMinutes) || 30) * 60;

    const toolbar = document.createElement('div');
    toolbar.className = 'quiz-toolbar no-print';
    const statusEl = document.createElement('div');
    statusEl.innerHTML = `<strong>${mode === 'exam' ? '⏱️ 计时模考' : '📝 练习模式'}</strong>（共 ${questions.length} 题）`;
    const timerEl = document.createElement('span');
    timerEl.style.cssText = 'margin-left:10px;font-weight:700;color:#8b5e3c;';
    if (mode === 'exam') statusEl.appendChild(timerEl);

    const btnWrap = document.createElement('div');
    btnWrap.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
    const submitBtn = document.createElement('button');
    submitBtn.className = 'btn btn-primary';
    submitBtn.type = 'button';
    submitBtn.textContent = '✅ 交卷批改';
    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn';
    resetBtn.type = 'button';
    resetBtn.textContent = '↺ 重做本卷';
    btnWrap.append(submitBtn, resetBtn);
    toolbar.append(statusEl, btnWrap);

    const summaryEl = document.createElement('div');
    summaryEl.style.display = 'none';
    summaryEl.className = 'tldr';

    const listEl = document.createElement('div');
    rootEl.innerHTML = '';
    rootEl.append(toolbar, summaryEl, listEl);

    if (mode === 'exam') {
      const updateClock = () => {
        const m = Math.floor(remainSec / 60);
        const s = remainSec % 60;
        timerEl.textContent = `剩余 ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      };
      updateClock();
      timerId = setInterval(() => {
        remainSec -= 1;
        updateClock();
        if (remainSec <= 0) {
          clearInterval(timerId);
          doSubmit();
        }
      }, 1000);
    }

    function renderQuestions() {
      listEl.innerHTML = '';
      questions.forEach((q, idx) => {
        const card = document.createElement('div');
        card.className = 'q-card';
        card.dataset.qid = q.id;

        const head = document.createElement('div');
        head.className = 'q-head';
        const meta = document.createElement('div');
        meta.className = 'q-meta';
        const typeLabel = q.type === 'multi' ? '多选' : q.type === 'tf' ? '判断' : q.type === 'short' ? '主观自评' : '单选';
        meta.innerHTML = `<span>${idx + 1}. [${typeLabel}]</span>`;
        if (q.badge) meta.innerHTML += `<span class="tag-freq">${q.badge}</span>`;
        if (q.lecture) meta.innerHTML += `<span class="tag-info">${q.lecture}</span>`;
        head.appendChild(meta);

        if (q.zh) {
          const zhBtn = document.createElement('button');
          zhBtn.type = 'button';
          zhBtn.className = 'btn no-print';
          zhBtn.textContent = '译';
          zhBtn.style.padding = '2px 8px';
          head.appendChild(zhBtn);
          var zhEl = document.createElement('div');
          zhEl.className = 'q-zh';
          zhEl.textContent = q.zh;
          zhBtn.addEventListener('click', () => zhEl.classList.toggle('open'));
        }
        card.appendChild(head);

        const qText = document.createElement('div');
        qText.innerHTML = q.q;
        card.appendChild(qText);
        if (zhEl) card.appendChild(zhEl);

        if (q.type === 'short') {
          const ta = document.createElement('textarea');
          ta.className = 'q-textarea';
          ta.placeholder = '先写出你的作答要点，交卷后对照踩分点自评...';
          ta.value = answers[q.id] || '';
          ta.addEventListener('input', () => { answers[q.id] = ta.value; });
          card.appendChild(ta);
        } else {
          const opts = q.type === 'tf' && !q.options ? ['A. 正确 (True)', 'B. 错误 (False)'] : (q.options || []);
          opts.forEach((optText, oi) => {
            const letter = String.fromCharCode(65 + oi);
            const label = document.createElement('label');
            label.className = 'option';
            const inp = document.createElement('input');
            inp.type = q.type === 'multi' ? 'checkbox' : 'radio';
            inp.name = `q_${q.id}`;
            inp.value = letter;
            const cur = answers[q.id];
            inp.checked = q.type === 'multi' ? Array.isArray(cur) && cur.includes(letter) : cur === letter;
            inp.addEventListener('change', () => {
              if (q.type === 'multi') {
                const s = new Set(Array.isArray(answers[q.id]) ? answers[q.id] : []);
                if (inp.checked) s.add(letter);
                else s.delete(letter);
                answers[q.id] = [...s].sort();
              } else {
                answers[q.id] = letter;
              }
            });
            const span = document.createElement('span');
            span.textContent = /^[A-F]\./.test(optText) ? optText : `${letter}. ${optText}`;
            label.append(inp, span);
            card.appendChild(label);
          });
        }

        const resBox = document.createElement('div');
        resBox.className = 'result-box';
        resBox.style.display = 'none';
        card.appendChild(resBox);
        listEl.appendChild(card);
      });
    }

    function doSubmit() {
      if (submitted) return;
      submitted = true;
      if (timerId) clearInterval(timerId);

      const resultsById = {};
      let okCount = 0;

      questions.forEach((q) => {
        const card = listEl.querySelector(`[data-qid="${q.id}"]`);
        const resBox = card.querySelector('.result-box');
        resBox.style.display = 'block';

        if (q.type === 'short') {
          card.classList.add('partial');
          resultsById[q.id] = { correct: false };
          const rubricHtml = Array.isArray(q.rubric)
            ? `<ul>${q.rubric.map((r) => `<li>${typeof r === 'string' ? r : `${r.point || ''}（${r.weight || ''}）`}</li>`).join('')}</ul>`
            : '';
          resBox.innerHTML = `<div class="rubric-box"><strong>标准答案与踩分权重：</strong><div>${q.answer || ''}</div>${rubricHtml}</div>`;
          const bar = document.createElement('div');
          bar.className = 'self-rate-bar no-print';
          [
            { k: 'mastered', label: '✅ 完全掌握（移出错题）', cls: 'btn-ok' },
            { k: 'partial', label: '⚠️ 漏踩分点（进错题本）', cls: 'btn-warn' },
            { k: 'miss', label: '❌ 不会（进错题本）', cls: 'btn-bad' },
          ].forEach((b) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `btn ${b.cls}`;
            btn.textContent = b.label;
            btn.addEventListener('click', () => {
              shortRatings[q.id] = b.k;
              card.classList.remove('correct', 'partial', 'wrong');
              if (b.k === 'mastered') {
                card.classList.add('correct');
                removeWrongById(q.id);
              } else {
                card.classList.add(b.k === 'partial' ? 'partial' : 'wrong');
                addWrongSnapshot(q, answers[q.id] || '', b.k);
              }
            });
            bar.appendChild(btn);
          });
          resBox.appendChild(bar);
        } else {
          const g = gradeObjective(q, answers[q.id]);
          resultsById[q.id] = g;
          if (g.correct) {
            okCount += 1;
            card.classList.add('correct');
          } else {
            card.classList.add('wrong');
            addWrongSnapshot(q, answers[q.id] ?? null, 'objective_wrong');
          }
          const ansText = Array.isArray(q.answer) ? q.answer.join('') : q.answer;
          const refHtml = q.refUrl ? ` <a href="${q.refUrl}">[${q.refLabel || '回看讲义'}]</a>` : '';
          resBox.innerHTML = `<strong>${g.correct ? '✅ 正确' : `❌ 错误（正确答案：${ansText}）`}</strong>：${q.explanation || ''}${refHtml}`;
        }
      });

      const objTotal = questions.filter((q) => q.type !== 'short').length;
      const pct = objTotal ? Math.round((okCount / objTotal) * 100) : 0;
      const weak = computeWeaknessByLecture(questions, resultsById);
      const weakHtml = mode === 'exam' && weak.length
        ? `<div class="weak-table"><strong>按讲次薄弱率：</strong>${weak.map((w) => `${w.lecture}(${w.wrong}/${w.total}, ${w.wrongRate}%)`).join(' ｜ ')}</div>`
        : '';
      summaryEl.style.display = 'block';
      summaryEl.innerHTML = `<strong>客观题得分：${okCount} / ${objTotal}（${pct}%）</strong>${weakHtml}`;

      saveQuizResult(quizId, { ok: okCount, total: objTotal, pct }, undefined);
      if (typeof onComplete === 'function') onComplete({ okCount, objTotal, pct, weak });
    }

    submitBtn.addEventListener('click', doSubmit);
    resetBtn.addEventListener('click', () => {
      if (timerId) clearInterval(timerId);
      submitted = false;
      remainSec = Math.max(1, Number(durationMinutes) || 30) * 60;
      Object.keys(answers).forEach((k) => delete answers[k]);
      summaryEl.style.display = 'none';
      renderQuestions();
    });

    renderQuestions();
    return { doSubmit };
  }

  function renderQuiz(rootOrId, opts = {}) {
    const containerId = typeof rootOrId === 'string' ? rootOrId : (rootOrId && rootOrId.id) || 'quiz-root';
    return mountQuiz({ ...opts, containerId });
  }

  return {
    PREFIX,
    markChapterRead,
    getReadChapters,
    gradeObjective,
    getWrongBook,
    addWrongSnapshot,
    removeWrongById,
    clearWrongBook,
    saveQuizResult,
    getQuizScores,
    computeWeaknessByLecture,
    mountQuiz,
    renderQuiz,
  };
});
