/* 心爻 · 应用逻辑 */
(function () {
  'use strict';

  const TOPICS = [
    { key: '事业', icon: '⚑' }, { key: '姻缘', icon: '❤' },
    { key: '学业', icon: '✎' }, { key: '人际', icon: '☺' },
    { key: '家庭', icon: '⌂' }, { key: '健康', icon: '✚' },
    { key: '财务', icon: '¥' }, { key: '综合', icon: '◈' }
  ];

  const $ = (id) => document.getElementById(id);
  let selectedTopic = '综合';
  let currentGua = null;
  let model = null;
  let cloud = null;
  let drawing = false;
  const HISTORY_KEY = 'xinyao_history_v1';
  const MAX_HISTORY = 30;

  /* ---------- 初始化 ---------- */
  function initTopics() {
    $('topics').innerHTML = TOPICS.map(t =>
      `<div class="topic${t.key === selectedTopic ? ' on' : ''}" data-topic="${t.key}">
         <span class="ico">${t.icon}</span><span class="lb">${t.key}</span>
       </div>`).join('');
    $('topics').querySelectorAll('.topic').forEach(el => {
      el.addEventListener('click', () => {
        selectedTopic = el.dataset.topic;
        $('topics').querySelectorAll('.topic').forEach(x => x.classList.remove('on'));
        el.classList.add('on');
      });
    });
  }

  function initCloud() {
    try {
      if (typeof WorkBuddyCloud === 'undefined') return;
      cloud = WorkBuddyCloud.createWorkBuddyCloud({
        endpoint: publicConfig.endpoint,
        publishableKey: publicConfig.publishableKey
      });
      cloud.llm.models.list().then(models => {
        const usable = (models || []).filter(m => m.disabled !== true && m.enabled !== false);
        // 优先选择普通对话模型，避免纯推理模型把内容放进 reasoning 通道
        const preferred = ['hunyuan-chat', 'default', 'auto'];
        for (const id of preferred) {
          const hit = usable.find(m => m.id === id);
          if (hit) { model = hit; break; }
        }
        if (!model && usable.length) model = usable.find(m => !m.onlyReasoning) || usable[0];
      }).catch(() => { /* 模型列表失败时，解读部分给出友好提示 */ });
    } catch (e) { cloud = null; }
  }

  /* ---------- 起卦 ---------- */
  function drawHexagram() {
    if (drawing) return;
    drawing = true;
    const btn = $('drawBtn');
    btn.disabled = true;
    btn.textContent = '起卦中…';
    $('result').style.display = 'block';

    // 随机模拟三枚铜钱六次，得到六爻（从下往上）
    let bits = '';
    for (let i = 0; i < 6; i++) {
      const coins = [0, 0, 0].map(() => Math.random() < 0.5 ? 0 : 1);
      const sum = coins.reduce((a, b) => a + b, 0);
      bits += (sum >= 2 ? '1' : '0'); // 三阳/二阳为阳爻，一阳/三阴为阴爻
    }
    const gua = HEXAGRAMS.find(g => g.lines === bits) || HEXAGRAMS[Math.floor(Math.random() * HEXAGRAMS.length)];
    currentGua = gua;

    renderGua(gua);
    $('aiText').innerHTML = '<span class="loading">正在生成结合主题的解读…</span>';
    $('angles').innerHTML = '';

    generateInterpretation(gua).then(() => {
      saveHistory(gua);
    }).finally(() => {
      drawing = false;
      btn.disabled = false;
      btn.textContent = '起一卦';
      $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function renderGua(gua) {
    // 六爻图形：从下往上绘制，界面自上而下显示为第6爻到第1爻
    const lines = gua.lines.split('').reverse();
    $('guaSym').innerHTML = lines.map(c =>
      `<i class="${c === '0' ? 'broken' : ''}"></i>`).join('');
    $('guaTag').textContent = `第 ${gua.n} 卦 · ${TOPICS.find(t => t.key === selectedTopic).icon}`;
    $('guaName').textContent = gua.name;
    $('guaTopic').textContent = `所问之事：${selectedTopic}`;
    $('classic').textContent = gua.ci;
    $('plain').textContent = gua.bai;
  }

  /* ---------- AI 解读 ---------- */
  const SYSTEM_PROMPT = [
    '你是「心爻」——一位温和、克制、富有洞察力的传统文化反思引导者。',
    '你的任务不是算命、不是预测结果、不是给建议清单，而是帮助用户看到他思考时忽略的角度。',
    '严格规则：',
    '1. 绝对禁止出现「吉卦、凶卦、大吉、凶、吉凶、运势好、运势差、凶险、不吉利」等对卦象或结果做好坏定义的词句。',
    '2. 禁止预测事情成败、禁止给出「应该/必须怎么做」的命令式建议。',
    '3. 只描述卦象所代表的处境、状态与值得留意的方面，用「或许」「可以留意」「你有没有想过」这类开放语气。',
    '4. 把用户所选主题自然地融入解读，让内容与该处境相关，但不要编造用户没有说过的具体事实。',
    '5. 结尾要温柔地把决定权还给用户，例如「最终怎么选，你比任何卦象都清楚」。',
    '6. 输出两段：第一段「解读」，约150-220字；第二段「视角」用2-3个问句，每个问句独立成行并以「· 」开头。',
    '7. 全程使用简体中文，语气平静、不煽情、不鸡汤。'
  ].join('');

  function buildUserPrompt(gua) {
    return [
      `所问主题：${selectedTopic}`,
      `卦象：第${gua.n}卦 ${gua.name}`,
      `卦辞原文：${gua.ci}`,
      `参考白话：${gua.bai}`,
      `知识库记录的需注意之处：${gua.notes.join('；')}`,
      '',
      '请按系统要求输出「解读」与「视角」两部分。'
    ].join('\n');
  }

  // 安全兜底：即使模型偶发输出吉凶词，也做替换处理
  function sanitize(text) {
    if (!text) return '';
    return text
      .replace(/大吉大利|大吉|吉卦|凶卦|凶险|不吉利|很吉利|运势好|运势差/g, '值得留意的处境')
      .replace(/\b吉凶\b/g, '不同面向')
      .replace(/(?<!不)吉利/g, '顺遂')
      .replace(/(?<!不)凶/g, '需要留心');
  }

  function splitAngles(text) {
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    const angleIdx = lines.findIndex(l => /^视角[:：]?$/.test(l) || l.startsWith('视角'));
    let introLines = angleIdx >= 0 ? lines.slice(0, angleIdx) : lines;
    let angleLines = angleIdx >= 0 ? lines.slice(angleIdx + 1) : [];
    let intro = introLines.join('\n').replace(/^解读[:：]?\s*/, '').trim();
    let angles = angleLines
      .map(l => l.replace(/^\d+[\.、)]\s*/, '').replace(/^[·•\-]\s*/, '').trim())
      .filter(l => l.length > 4 && l.endsWith('？'));
    if (!angles.length) angles = currentGua.angles.slice();
    return { intro: intro || currentGua.bai, angles: angles.slice(0, 3) };
  }

  async function ensureModel() {
    if (model) return true;
    if (!cloud) return false;
    try {
      const models = await cloud.llm.models.list();
      const usable = (models || []).filter(m => m.disabled !== true && m.enabled !== false);
      const preferred = ['hunyuan-chat', 'default', 'auto'];
      for (const id of preferred) {
        const hit = usable.find(m => m.id === id);
        if (hit) { model = hit; break; }
      }
      if (!model && usable.length) model = usable.find(m => !m.onlyReasoning) || usable[0];
    } catch (e) { return false; }
    return !!model;
  }

  async function generateInterpretation(gua) {
    const ready = await ensureModel();
    if (!ready) {
      // 无云端能力时，展示知识库内置的解读与视角，并明确说明
      $('aiText').textContent = '当前无法连接 AI 解读服务，下面展示的是知识库内置解读。';
      $('angles').innerHTML = gua.angles.map(a => `<div class="angle">${escapeHtml(a)}</div>`).join('');
      return;
    }

    let answer = '';
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      for await (const chunk of cloud.llm.chat.completions.create({
        model: model.id,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(gua) }
        ],
        stream: true,
        temperature: 0.7,
        signal: controller.signal
      })) {
        const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
        if (delta && delta.content) answer += delta.content;
      }
      clearTimeout(timer);
      if (!answer.trim()) throw new Error('empty');
      const clean = sanitize(answer.trim());
      const parsed = splitAngles(clean);
      $('aiText').textContent = parsed.intro;
      $('angles').innerHTML = parsed.angles.map(a => `<div class="angle">${escapeHtml(a)}</div>`).join('');
    } catch (err) {
      $('aiText').innerHTML = 'AI 解读暂时不可用，已为你展示知识库内置解读。<span class="err">' +
        '可稍后重试；若持续出现，请检查网络或联系开发者。</span>';
      $('angles').innerHTML = gua.angles.map(a => `<div class="angle">${escapeHtml(a)}</div>`).join('');
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------- 历史 ---------- */
  function saveHistory(gua) {
    try {
      let list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      list.unshift({ n: gua.n, name: gua.name, topic: selectedTopic, time: new Date().toLocaleString('zh-CN') });
      list = list.slice(0, MAX_HISTORY);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch (e) { /* 隐私模式下忽略 */ }
  }

  function renderHistory() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch (e) {}
    const box = $('histList');
    if (!list.length) { box.innerHTML = '<div class="empty">还没有记录，起一卦试试吧</div>'; return; }
    box.innerHTML = list.map((h, i) =>
      `<div class="hitem" data-i="${i}"><div class="l">第${h.n}卦 ${h.name} · ${h.topic}</div><div class="r">${h.time}</div></div>`).join('');
    box.querySelectorAll('.hitem').forEach(el => el.addEventListener('click', () => {
      const h = list[parseInt(el.dataset.i, 10)];
      const gua = HEXAGRAMS.find(g => g.n === h.n);
      if (gua) {
        selectedTopic = h.topic;
        initTopics();
        currentGua = gua;
        renderGua(gua);
        $('aiText').textContent = '这是历史记录，当时生成的解读未保存。点击下方「重新起一卦」可获得新的解读。';
        $('angles').innerHTML = gua.angles.map(a => `<div class="angle">${escapeHtml(a)}</div>`).join('');
        $('result').style.display = 'block';
        $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }));
  }

  /* ---------- 事件 ---------- */
  $('drawBtn').addEventListener('click', drawHexagram);
  $('againBtn').addEventListener('click', drawHexagram);
  $('toggleHist').addEventListener('click', () => {
    const p = $('histPanel');
    const show = p.style.display === 'none';
    p.style.display = show ? 'block' : 'none';
    if (show) renderHistory();
  });

  initTopics();
  initCloud();
})();
