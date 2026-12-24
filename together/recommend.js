// 益起出發 — AI 推薦（依使用者的敘述推薦適合的項目）
//
// 流程分兩步，AI 只負責第 1 步：
//   1. 理解敘述 → 轉成固定格式的「個人條件」（身分、科系、學校、想做什麼、有興趣的主題…）
//      - 有設定 GEMINI_API_KEY 或 ANTHROPIC_API_KEY：請大型語言模型擷取，再逐欄檢查格式
//      - 沒設定、逾時或失敗：改用規則判讀（一定有結果）
//   2. 用個人條件對每一筆資料打分數 → 列出推薦理由與要注意的地方
//      這一步完全由程式依資料欄位計算，不讓 AI 自己編推薦內容，避免出現資料庫裡沒有的資訊。

const LEVELS = ['高中職', '大學', '研究所'];
const DEPARTMENTS = ['醫學系', '牙醫學系', '藥學系', '護理學系', '其他醫藥衛生科系', '其他科系'];
const IDENTITIES = ['清寒/經濟弱勢', '原住民'];
const CITIES = ['臺北', '新北', '桃園', '臺中', '臺南', '高雄', '基隆', '新竹', '苗栗', '彰化', '南投', '雲林', '嘉義', '屏東', '宜蘭', '花蓮', '臺東', '澎湖', '金門', '連江'];
const GOALS = ['獎學金', '競賽', '研究', '出國', '創業', '社會參與', '創作', '辦活動'];
const TOPICS = ['醫療', 'AI', '程式', '資安', '數據', '設計', '攝影', '影片', '寫作', '商業', '永續', '海洋', '觀光', '藝術'];

// 主題 → 資料裡會出現的字
const TOPIC_WORDS = {
  醫療: ['醫療', '醫學', '生醫', '健康', '醫工', '照護', '醫院', '臨床'],
  AI: ['ai', '人工智慧', '機器學習', '資料科學', '演算法'],
  程式: ['黑客松', '程式', '軟體', '開發', 'app', 'hackathon'],
  資安: ['資安', '資通安全'],
  數據: ['數據', '資料科學', '大數據', 'kaggle'],
  設計: ['設計', 'ux', '視覺', '工業設計'],
  攝影: ['攝影'],
  影片: ['影片', '影音', '微電影', '動畫'],
  寫作: ['文學', '寫作', '散文', '小說', '劇本', '創作獎勵'],
  商業: ['商業', '行銷', '品牌', '企劃', '提案'],
  永續: ['永續', '淨零', 'sdgs', 'esg', '減碳', '環境'],
  海洋: ['海洋'],
  觀光: ['觀光', '遊程', '旅遊'],
  藝術: ['藝術', '藝文', '展演', '表演'],
};

// 目標 → 判斷一筆資料符不符合
const GOAL_TESTS = {
  獎學金: (g, h) => g.fundingType === '獎學金' || h.includes('助學金'),
  競賽: (g) => ['競賽獎金', '榮譽獎項'].includes(g.fundingType),
  研究: (g, h) => ['研究', '論文', '專題'].some((w) => h.replace(/研究(人員|員|所|生|機構|院)/g, '').includes(w)),
  出國: (g, h) => ['海外', '出國', '研修', '見習', '交換', '國際青年', '築夢'].some((w) => h.includes(w)),
  創業: (g, h) => ['創業', '新創', '社會企業'].some((w) => h.includes(w)),
  社會參與: (g, h) => ['社區', '公益', '社會', 'sdgs', '偏鄉', '志工', '關懷'].some((w) => h.includes(w)),
  創作: (g, h) => ['創作', '文學', '藝術', '藝文', '設計'].some((w) => h.includes(w)),
  辦活動: (g, h) => ['政府補助', '專案贊助', '學校補助'].includes(g.fundingType) || h.includes('活動'),
};

const SCHOOL_ALIASES = [
  ['臺北醫學大學', ['北醫', '臺北醫學大學', '台北醫學大學', 'tmu']],
  ['國立臺灣大學', ['臺大', '台大', '臺灣大學', '台灣大學', 'ntu']],
  ['國立陽明交通大學', ['陽明交大', '陽明交通', '陽交大', 'nycu']],
  ['國立成功大學', ['成大', '成功大學']],
  ['中國醫藥大學', ['中國醫', '中國醫藥']],
  ['高雄醫學大學', ['高醫', '高雄醫學']],
  ['中山醫學大學', ['中山醫']],
  ['長庚大學', ['長庚']],
  ['輔仁大學', ['輔大', '輔仁']],
  ['慈濟大學', ['慈濟大學']],
  ['馬偕醫學院', ['馬偕']],
  ['國防醫學院', ['國防醫']],
];

const norm = (t) => String(t || '').toLowerCase().replace(/台/g, '臺');
const pickList = (v, allowed) => (Array.isArray(v) ? [...new Set(v.filter((x) => allowed.includes(x)))] : []);
const pickOne = (v, allowed) => (allowed.includes(v) ? v : '');

function emptyProfile() {
  return { level: '', year: null, department: '', school: '', identities: [], cities: [], team: '', goals: [], topics: [], openOnly: false };
}

// 檢查 AI 回傳的內容：只接受規定的欄位與選項
function sanitizeProfile(p) {
  const out = emptyProfile();
  if (!p || typeof p !== 'object') return out;
  out.level = pickOne(p.level, LEVELS);
  const year = Number(p.year);
  out.year = Number.isInteger(year) && year >= 1 && year <= 7 ? year : null;
  out.department = pickOne(p.department, DEPARTMENTS);
  const school = String(p.school || '').trim().slice(0, 30);
  out.school = SCHOOL_ALIASES.some(([name]) => name === school) ? school : canonicalSchool(school);
  out.identities = pickList(p.identities, IDENTITIES);
  out.cities = pickList((p.cities || []).map((c) => norm(c).replace(/[市縣]$/, '')), CITIES);
  out.team = pickOne(p.team, ['個人', '團隊']);
  out.goals = pickList(p.goals, GOALS);
  out.topics = pickList(p.topics, TOPICS);
  out.openOnly = p.openOnly === true;
  return out;
}

function canonicalSchool(text) {
  const t = norm(text);
  for (const [name, words] of SCHOOL_ALIASES) if (words.some((w) => t.includes(norm(w)))) return name;
  return '';
}

// ---------- 規則判讀（沒有 AI 也能用） ----------
function ruleProfile(text) {
  const t = norm(text);
  const has = (...words) => words.some((w) => t.includes(norm(w)));
  const p = emptyProfile();

  if (has('研究所', '碩士', '博士', '研究生', '碩一', '碩二', '博一')) p.level = '研究所';
  else if (has('高中', '高職', '高一', '高二', '高三')) p.level = '高中職';
  else if (has('大學', '大專', '年級', '大一', '大二', '大三', '大四', '大五', '大六', '大七', '系', '學院', '醫學生')) p.level = '大學';
  const yearMatch = t.match(/大([一二三四五六七])/) || t.match(/([一二三四五六七])年級/);
  if (yearMatch) p.year = '一二三四五六七'.indexOf(yearMatch[1]) + 1;

  if (has('牙醫')) p.department = '牙醫學系';
  else if (has('藥學')) p.department = '藥學系';
  else if (has('護理')) p.department = '護理學系';
  else if (has('醫學系', '醫學生', '醫科', '醫學系學生')) p.department = '醫學系';
  else if (has('公衛', '醫技', '營養', '物治', '職治', '呼吸治療', '醫學院')) p.department = '其他醫藥衛生科系';
  else if (/[\u4e00-\u9fff]{1,6}系/.test(text)) p.department = '其他科系';

  p.school = canonicalSchool(text);

  if (has('清寒', '低收', '中低收', '弱勢', '單親', '隔代', '家境', '經濟困難', '經濟不好', '經濟狀況', '吃緊', '經濟壓力', '經濟負擔', '沒什麼錢', '缺錢', '繳不起', '學貸', '打工賺學費')) p.identities.push('清寒/經濟弱勢');
  if (has('原住民', '原民')) p.identities.push('原住民');

  // 學校名稱裡的縣市（例如「臺北醫學大學」）不算設籍地
  const tNoSchool = SCHOOL_ALIASES.flatMap(([name, words]) => [name, ...words]).reduce((acc, w) => acc.split(norm(w)).join(' '), t);
  for (const city of CITIES) if (tNoSchool.includes(norm(city))) p.cities.push(city);

  if (has('團隊', '組隊', '我們', '隊友', '同學一起', '跟朋友')) p.team = '團隊';
  else if (has('一個人', '個人', '自己')) p.team = '個人';

  const goalWords = {
    獎學金: ['獎學金', '助學金', '學費', '生活費', '補貼', '缺錢', '需要錢'],
    競賽: ['比賽', '競賽', '黑客松', '徵件', '挑戰賽', '參賽', '得獎'],
    研究: ['研究', '論文', '實驗室', '專題', '發表', 'paper'],
    出國: ['出國', '海外', '交換', '見習', '國外', '國際交流', '遊學'],
    創業: ['創業', '新創', '開公司', '商業模式'],
    社會參與: ['社區', '公益', '偏鄉', '志工', '服務', '社會'],
    創作: ['創作', '寫作', '藝術', '設計作品'],
    辦活動: ['辦活動', '營隊', '社團', '活動經費', '辦一個'],
  };
  for (const [goal, words] of Object.entries(goalWords)) if (has(...words)) p.goals.push(goal);

  for (const [topic, words] of Object.entries(TOPIC_WORDS)) if (has(...words)) p.topics.push(topic);
  if (/(^|[^a-z])ai([^a-z]|$)/i.test(text) && !p.topics.includes('AI')) p.topics.push('AI');
  if (['醫學系', '牙醫學系', '藥學系', '護理學系', '其他醫藥衛生科系'].includes(p.department) && !p.topics.includes('醫療')) p.topics.push('醫療');

  if (has('還沒截止', '現在可以申請', '近期', '馬上', '最近')) p.openOnly = true;
  return p;
}

// ---------- 大型語言模型判讀（有設定金鑰才會用） ----------
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 12000;
let lastAiError = '';

function llmInstruction(text) {
  return [
    '你是資料擷取器。請從使用者的自我描述中，擷取申請獎學金、補助與比賽會用到的條件。',
    '只輸出一個 JSON 物件，不要任何其他文字。沒提到的欄位用空字串、null 或空陣列，不要猜。',
    '欄位與允許的值：',
    `level: ${LEVELS.join(' | ')} | ""`,
    'year: 1~7 的整數（大幾），或 null',
    `department: ${DEPARTMENTS.join(' | ')} | ""`,
    'school: 學校全名，例如「臺北醫學大學」，沒提到用 ""',
    `identities: 陣列，只能包含 ${IDENTITIES.join('、')}（只有使用者明確說到經濟困難、低收入、清寒或原住民身分才填）`,
    `cities: 陣列，使用者設籍或居住的縣市，只能用 ${CITIES.join('、')}`,
    'team: 個人 | 團隊 | ""',
    `goals: 陣列，想做的事，只能用 ${GOALS.join('、')}`,
    `topics: 陣列，有興趣的主題，只能用 ${TOPICS.join('、')}`,
    'openOnly: 使用者是否只想看現在還能申請的（true/false）',
    '',
    `使用者描述：「${text}」`,
  ].join('\n');
}

function parseJsonLoose(s) {
  const m = String(s || '').match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : null;
}

// 新申請的金鑰不一定能用舊模型，所以依序嘗試；找不到模型或沒有權限就換下一個
const GEMINI_MODELS = process.env.GEMINI_MODEL
  ? [process.env.GEMINI_MODEL]
  : ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];
let geminiWorking = '';

async function callGemini(text, signal) {
  const models = geminiWorking ? [geminiWorking, ...GEMINI_MODELS.filter((m) => m !== geminiWorking)] : GEMINI_MODELS;
  let lastErr;
  for (const model of models) {
    try {
      const out = await callGeminiModel(model, text, signal);
      geminiWorking = model;
      return out;
    } catch (err) {
      lastErr = err;
      if (!err.tryNext) throw err;
    }
  }
  throw lastErr;
}

async function callGeminiModel(model, text, signal) {
  const base = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
  const res = await fetch(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: llmInstruction(text) }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    const err = new Error(`Gemini ${model} ${res.status} ${String(detail?.error?.message || '').slice(0, 160)}`);
    err.tryNext = [403, 404].includes(res.status);
    throw err;
  }
  const data = await res.json();
  return parseJsonLoose(data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join(''));
}

async function callClaude(text, signal) {
  const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
  const base = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 400, temperature: 0, messages: [{ role: 'user', content: llmInstruction(text) }] }),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(`Claude ${model} ${res.status} ${String(detail?.error?.message || '').slice(0, 160)}`);
  }
  const data = await res.json();
  return parseJsonLoose((data?.content || []).map((c) => c.text || '').join(''));
}

function llmProvider() {
  if (process.env.GEMINI_API_KEY) return { name: 'Gemini', call: callGemini };
  if (process.env.ANTHROPIC_API_KEY) return { name: 'Claude', call: callClaude };
  return null;
}

async function understand(text) {
  const rules = ruleProfile(text);
  const provider = llmProvider();
  if (!provider) return { profile: rules, source: 'rules' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const ai = sanitizeProfile(await provider.call(text, controller.signal));
    // AI 沒抓到、規則有抓到的，用規則補上
    const merged = { ...ai };
    for (const key of ['level', 'department', 'school', 'team']) if (!merged[key]) merged[key] = rules[key];
    if (!merged.year) merged.year = rules.year;
    for (const key of ['identities', 'cities', 'goals', 'topics']) merged[key] = [...new Set([...ai[key], ...rules[key]])];
    merged.openOnly = ai.openOnly || rules.openOnly;
    lastAiError = '';
    return { profile: merged, source: 'ai', provider: provider.name };
  } catch (err) {
    lastAiError = err.name === 'AbortError' ? `${provider.name} 超過 ${LLM_TIMEOUT_MS / 1000} 秒沒有回應` : err.message;
    console.warn(`[推薦] ${lastAiError}，改用規則判讀`);
    return { profile: rules, source: 'rules', fallback: true, aiError: lastAiError };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 依條件打分數 ----------
const MED_DEPTS = ['醫學系', '牙醫學系', '藥學系', '護理學系', '其他醫藥衛生科系'];

function scoreGrant(g, p, daysLeft) {
  const h = norm([g.name, g.highlight, g.category, g.fundingType, ...(g.fields || []), g.description].join(' '));
  const reasons = [];
  const cautions = [];
  let score = 0;
  let relevant = 0; // 跟使用者想做的事或主題有關的程度

  // 學校限制
  const schoolOnly = (g.schools || []).filter((s) => SCHOOL_ALIASES.some(([name]) => name === s));
  if (schoolOnly.length) {
    if (p.school && schoolOnly.includes(p.school)) { score += 4; relevant += 2; reasons.push(`限${p.school}學生申請，條件相符`); }
    else if (p.school) return null;
    else { score -= 2; cautions.push(`限${schoolOnly.join('、')}學生申請`); }
  }
  // 科系限制
  const deptOnly = (g.departments || []).filter((d) => d !== '不限');
  if (deptOnly.length) {
    if (p.department && deptOnly.includes(p.department)) { score += 4; relevant += 2; reasons.push(`專為${deptOnly.join('、')}學生設置`); }
    else if (p.department) return null;
    else { score -= 2; cautions.push(`限${deptOnly.join('、')}學生申請`); }
  } else if (g.group === 'MED' && MED_DEPTS.includes(p.department)) {
    score += 2; relevant += 1; reasons.push('適合醫學相關科系參加');
  }

  // 身分限制
  const ids = g.identities || [];
  if (ids.includes('清寒/經濟弱勢')) {
    if (p.identities.includes('清寒/經濟弱勢')) { score += 3; relevant += 2; reasons.push('提供經濟需要協助之學生申請'); }
    else { score -= 4; cautions.push('須具清寒或經濟弱勢資格'); }
  }
  if (ids.includes('原住民')) {
    if (p.identities.includes('原住民')) { score += 3; relevant += 1; reasons.push('設有原住民學生名額'); }
    else { score -= 4; cautions.push('須具原住民身分'); }
  }
  if (ids.includes('在地設籍')) {
    const text = norm(`${g.name} ${g.highlight}`);
    const cities = CITIES.filter((c) => text.includes(norm(c)) || (c === '臺北' && text.includes('萬華')));
    const hit = cities.filter((c) => p.cities.includes(c));
    if (hit.length) { score += 2; relevant += 1; reasons.push(`符合${hit.join('、')}設籍條件`); }
    else { score -= 3; cautions.push(cities.length ? `限設籍${cities.join('、')}` : '有設籍地區限制'); }
  }
  if (ids.includes('其他條件（見說明）')) cautions.push('另有資格條件，詳見說明');

  // 學制
  if (p.level === '大學' && /碩博士|研究生/.test(g.highlight || '') && !/大專|大學/.test(g.highlight || '')) { score -= 3; cautions.push('主要對象為研究生'); }
  if (p.level === '研究所' && (g.years || []).some((y) => /^大[一二三四五六七]$/.test(y))) { score -= 2; cautions.push('主要對象為大學部學生'); }
  const yearsListed = (g.years || []).filter((y) => /^大[一二三四五六七]$/.test(y));
  if (p.year && yearsListed.length && !yearsListed.includes(`大${'一二三四五六七'[p.year - 1]}`)) { score -= 3; cautions.push(`限${yearsListed.join('、')}`); }

  // 想做的事
  for (const goal of p.goals) {
    if (GOAL_TESTS[goal](g, h)) { score += 3; relevant += 2; reasons.push(`符合「${goal}」需求`); }
  }
  // 主題
  const topicHits = p.topics.filter((t) => TOPIC_WORDS[t].some((w) => h.includes(norm(w))));
  if (topicHits.length) { score += 2 * Math.min(topicHits.length, 2); relevant += topicHits.length; reasons.push(`與${topicHits.join('、')}主題相關`); }

  // 個人或團隊
  const apps = g.applicants || [];
  const teamOk = apps.some((a) => a.includes('團隊'));
  const soloOk = apps.includes('個人');
  if (p.team === '團隊' && teamOk) score += 1;
  if (p.team === '個人' && !soloOk && teamOk) { score -= 2; cautions.push('須組隊報名'); }
  if (p.team === '團隊' && !teamOk && soloOk) cautions.push('以個人名義申請');

  // 時間
  const left = daysLeft(g.deadline);
  if (left !== null && left < 0) {
    if (p.openOnly) return null;
    score -= 2; cautions.push('本年度已截止，可預先準備下一屆');
  } else if (left !== null) {
    score += 1; reasons.push(left <= 30 ? `距截止日剩 ${left} 天` : `目前開放申請（剩 ${left} 天）`);
  }  // 沒有明確截止日的，畫面上的截止欄會顯示時程說明

  if (g.isCategory) { score -= 0.5; cautions.push('此為同類競賽彙整，需另行查詢個別賽事'); }
  if (g.verifiedAt) score += 0.5;

  return { score, relevant, reasons, cautions: cautions.slice(0, 3) };
}

function describeProfile(p) {
  const chips = [];
  if (p.school) chips.push(p.school);
  if (p.department) chips.push(p.department);
  if (p.level) chips.push(p.year ? `${p.level}${'一二三四五六七'[p.year - 1]}年級` : p.level);
  chips.push(...p.identities, ...p.cities.map((c) => `設籍／居住：${c}`));
  if (p.team) chips.push(p.team === '團隊' ? '團隊申請' : '個人申請');
  chips.push(...p.goals.map((g) => `需求：${g}`));
  chips.push(...p.topics.map((t) => `主題：${t}`));
  if (p.openOnly) chips.push('僅限開放申請中');
  return chips;
}

async function recommend(text, { list, daysLeft, limit = 8 }) {
  const { profile, source, provider, fallback, aiError } = await understand(text);
  const chips = describeProfile(profile);
  const hasIntent = profile.goals.length || profile.topics.length || profile.department || profile.identities.length;
  if (!hasIntent) {
    return { profile, chips, source, provider, fallback, aiError, items: [], total: 0, needMore: true };
  }
  const scored = [];
  for (const g of list) {
    const r = scoreGrant(g, profile, daysLeft);
    if (!r || r.relevant < 1 || r.score < 2) continue;
    scored.push({ g, ...r });
  }
  scored.sort((a, b) => b.score - a.score || b.relevant - a.relevant || a.g.order - b.g.order);
  return { profile, chips, source, provider, fallback, aiError, total: scored.length, items: scored.slice(0, limit) };
}

function aiStatus() {
  const provider = llmProvider();
  return { provider: provider ? provider.name : null, model: provider && provider.name === 'Gemini' ? geminiWorking || GEMINI_MODELS[0] : provider ? process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5' : null, lastError: lastAiError || null };
}

module.exports = { recommend, aiStatus, ruleProfile, sanitizeProfile, scoreGrant };
