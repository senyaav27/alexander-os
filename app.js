(() => {
  'use strict';

  const STORAGE_KEY = 'alexander_os_v1';
  const SECURITY_KEY = 'alexander_os_security_v11';
  const memoryStorage = new Map();
  const safeStorage = {
    getItem(key) {
      try { return window.localStorage.getItem(key); } catch (error) { return memoryStorage.has(key) ? memoryStorage.get(key) : null; }
    },
    setItem(key, value) {
      try { window.localStorage.setItem(key, value); return true; } catch (error) { memoryStorage.set(key, String(value)); return false; }
    },
    removeItem(key) {
      try { window.localStorage.removeItem(key); } catch (error) { memoryStorage.delete(key); }
    }
  };
  function loadSecurity() {
    try {
      const parsed = JSON.parse(safeStorage.getItem(SECURITY_KEY) || '{}');
      return {
        pinEnabled: Boolean(parsed.pinEnabled && parsed.pinHash && parsed.pinSalt),
        pinHash: parsed.pinHash || '',
        pinSalt: parsed.pinSalt || '',
        faceIdEnabled: Boolean(parsed.faceIdEnabled && parsed.faceCredentialId),
        faceCredentialId: parsed.faceCredentialId || '',
        failedAttempts: 0,
        blockedUntil: 0
      };
    } catch (error) {
      return { pinEnabled: false, pinHash: '', pinSalt: '', faceIdEnabled: false, faceCredentialId: '', failedAttempts: 0, blockedUntil: 0 };
    }
  }

  function saveSecurity() {
    safeStorage.setItem(SECURITY_KEY, JSON.stringify({
      pinEnabled: security.pinEnabled,
      pinHash: security.pinHash,
      pinSalt: security.pinSalt,
      faceIdEnabled: security.faceIdEnabled,
      faceCredentialId: security.faceCredentialId
    }));
  }

  const bytesToBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const base64ToBytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
  const concatBytes = (...parts) => {
    const arrays = parts.map(part => part instanceof Uint8Array ? part : new Uint8Array(part));
    const output = new Uint8Array(arrays.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    arrays.forEach(part => { output.set(part, offset); offset += part.length; });
    return output;
  };

  let security = loadSecurity();
  let lastActivityAt = Date.now();
  let appLocked = false;
  let faceUnlockPending = false;
  let faceAutoTimer = null;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const clone = value => typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
  const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const pad = value => String(value).padStart(2, '0');
  const localISO = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const todayISO = () => localISO(new Date());
  const parseISO = value => value ? new Date(`${value}T12:00:00`) : null;
  const addDays = (date, amount) => { const result = new Date(date); result.setDate(result.getDate() + amount); return result; };
  const startOfWeek = (date = new Date()) => { const result = new Date(date); const day = result.getDay() || 7; result.setDate(result.getDate() - day + 1); result.setHours(0, 0, 0, 0); return result; };
  const endOfWeek = date => { const result = addDays(startOfWeek(date), 6); result.setHours(23, 59, 59, 999); return result; };
  const startOfDay = (date = new Date()) => { const result = new Date(date); result.setHours(0, 0, 0, 0); return result; };
  const startOfMonth = (date = new Date()) => new Date(date.getFullYear(), date.getMonth(), 1);
  const endOfMonth = (date = new Date()) => new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999);
  const dateInRange = (iso, start, end) => { const date = parseISO(iso); return Boolean(date && date >= start && date <= end); };
  const rubleFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const money = value => `${rubleFormat.format(Number(value || 0))} ₽`;
  const numberText = value => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(Number(value || 0));
  const dateText = value => value ? new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }).format(parseISO(value)) : 'Без срока';
  const longDateText = value => value ? new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).format(parseISO(value)) : 'Не указано';
  const fullDate = () => new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const monthLabel = date => new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(date).replace('.', '');
  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' })[char]);
  const sum = values => values.reduce((total, value) => total + Number(value || 0), 0);

  const transactionDelta = tx => Number(tx?.amount || 0) * (tx?.type === 'income' ? 1 : -1);

  function accountLedgerDelta(target, accountId) {
    return sum((target?.transactions || []).filter(tx => tx.accountId === accountId).map(transactionDelta));
  }

  function normalizeAccountLedger(target) {
    target.accounts ||= [];
    target.transactions ||= [];
    target.accounts.forEach(account => {
      const current = Number(account.balance || 0);
      if (!Number.isFinite(Number(account.baseBalance))) {
        account.baseBalance = current - accountLedgerDelta(target, account.id);
      } else {
        account.baseBalance = Number(account.baseBalance || 0);
        account.balance = account.baseBalance + accountLedgerDelta(target, account.id);
      }
    });
    return target;
  }

  function recalculateAccountBalances(target = state) {
    if (!target?.accounts) return target;
    const deltas = new Map();
    for (const transaction of target.transactions || []) {
      deltas.set(transaction.accountId,(deltas.get(transaction.accountId) || 0) + transactionDelta(transaction));
    }
    for (const account of target.accounts) {
      const delta = deltas.get(account.id) || 0;
      if (!Number.isFinite(Number(account.baseBalance))) account.baseBalance = Number(account.balance || 0) - delta;
      account.baseBalance = Number(account.baseBalance || 0);
      account.balance = account.baseBalance + delta;
    }
    return target;
  }

  function setAccountCurrentBalance(account, currentBalance) {
    if (!account) return;
    const desired = Number(currentBalance || 0);
    account.baseBalance = desired - accountLedgerDelta(state, account.id);
    account.balance = desired;
  }

  const INCOME_CATEGORIES = [
    ['salary', 'Зарплата'], ['client', 'Клиенты'], ['project_income', 'Свои проекты'], ['shop', 'Магазин'], ['refund', 'Возврат'], ['gift_income', 'Подарок'], ['other_income', 'Другой доход']
  ];
  const EXPENSE_CATEGORIES = [
    ['groceries', 'Продукты'], ['cafes', 'Кафе и доставка'], ['transport', 'Транспорт'], ['taxi', 'Такси'], ['housing', 'Жильё'], ['subscriptions', 'Подписки'], ['health', 'Здоровье'], ['clothing', 'Одежда'], ['entertainment', 'Развлечения'], ['education', 'Обучение'], ['business', 'Бизнес'], ['gifts', 'Подарки'], ['debt_payment', 'Долги и кредиты'], ['travel', 'Путешествия'], ['other_expense', 'Другое']
  ];
  const ALL_CATEGORIES = new Map([...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES]);
  const CATEGORY_REDUCIBLE = new Set(['cafes', 'taxi', 'subscriptions', 'clothing', 'entertainment', 'travel', 'other_expense']);

  function freshState() {
    return {
      version: 14.1,
      profile: {
        name: 'Александр',
        capitalTarget: 1000000,
        monthlyIncomeTarget: 200000,
        monthlyIncomeTargets: {},
        cushionTarget: 200000,
        monthlyExpenseLimit: 70000,
        dashboardHeroMetric: 'capital',
        dashboardLeftMetric: 'income',
        dashboardRightMetric: 'cushion',
        theme: 'black',
        notificationsEnabled: false,
        lastBackup: null,
        lastChatGPTExport: null,
        progressRange: '6m',
        lastExpenseCategory: 'groceries',
        lastExpenseAccountId: '',
        autoLockMinutes: 1,
        lockOnBackground: true,
        recurringReminderDays: 3,
        lastWeeklyReviewWeek: '',
        lastDiagnosticsAt: null,
        expenseCategoryAliases: {}
      },
      weeklyTaskGoals: [],
      tasks: [
        { id: uid(), title: 'Определить 3 главные задачи дня', projectId: '', project: 'Личное управление', priority: 'high', due: todayISO(), dueTime: '', status: 'todo', notes: '', repeat: 'none', reminder: 'none', createdAt: new Date().toISOString(), completedAt: null },
        { id: uid(), title: 'Проверить финансы и обязательные платежи', projectId: '', project: 'Финансы', priority: 'medium', due: todayISO(), dueTime: '', status: 'todo', notes: '', repeat: 'weekly', reminder: 'none', createdAt: new Date().toISOString(), completedAt: null }
      ],
      accounts: [{ id: uid(), name: 'Основной баланс', type: 'card', purpose: 'general', baseBalance: 0, balance: 0, isDefault: true }],
      transactions: [],
      obligations: [],
      projects: [],
      goals: [
        { id: uid(), title: 'Капитал 1 000 000 ₽', current: 0, target: 1000000, deadline: '2026-12-31', unit: '₽', monthlyPlan: 0, nextAction: '', autoSource: 'capital', createdAt: new Date().toISOString() },
        { id: uid(), title: 'Доход 200 000 ₽ в месяц', current: 0, target: 200000, deadline: '2026-12-31', unit: '₽', monthlyPlan: 200000, nextAction: '', autoSource: 'monthlyIncome', createdAt: new Date().toISOString() }
      ],
      habits: [
        { id: uid(), title: 'Профессиональное развитие', logs: {}, targetPerWeek: 5, schedule: [1, 2, 3, 4, 5] },
        { id: uid(), title: 'Работа над личным проектом', logs: {}, targetPerWeek: 5, schedule: [1, 2, 3, 4, 5] },
        { id: uid(), title: 'Чтение', logs: {}, targetPerWeek: 5, schedule: [1, 2, 3, 4, 5] },
        { id: uid(), title: 'Спорт', logs: {}, targetPerWeek: 2, schedule: [4, 5] },
        { id: uid(), title: 'Без импульсивных покупок', logs: {}, targetPerWeek: 7, schedule: [1, 2, 3, 4, 5, 6, 0] }
      ],
      workoutProfile: {
        height: 177,
        age: 28,
        weight: 89,
        targetWeight: 82,
        startWeight: 89,
        goal: 'weight_loss',
        level: 'none',
        days: 0,
        equipment: 'none',
        savedAt: null
      },
      bodyLogs: [],
      focusItems: [],
      impulsePurchases: [],
      clientPipeline: [],
      incomeLevers: [],
      monthlyReviews: [],
      appNotifications: [],
      weeklyReviews: [],
      noteFolders: [{ id: 'inbox', name: 'Входящие', createdAt: new Date().toISOString() }],
      notes: [],
      history: [],
      trash: [],
      recurringRules: [],
      customExpenseCategories: [],
      workoutLogs: [],
      workoutFavorites: [],
      lifeMap: [],
      lifeMapOrder: ['travel', 'wish', 'dream', 'goal', 'done'],
      snapshots: []
    };
  }

  function ensureAccountIntegrity(target) {
    target.accounts = Array.isArray(target.accounts) ? target.accounts : [];
    target.transactions = Array.isArray(target.transactions) ? target.transactions : [];

    let defaultAccount = target.accounts.find(account => account.isDefault);
    if (!defaultAccount) defaultAccount = target.accounts.find(account => account.name === 'Основной баланс');
    if (!defaultAccount) {
      defaultAccount = { id: uid(), name: 'Основной баланс', type: 'card', purpose: 'general', baseBalance: 0, balance: 0, isDefault: true };
      target.accounts.unshift(defaultAccount);
    }

    target.accounts.forEach(account => { account.isDefault = account.id === defaultAccount.id; });
    const accountIds = new Set(target.accounts.map(account => account.id));
    const orphaned = target.transactions.filter(tx => !tx.accountId || !accountIds.has(tx.accountId));
    if (orphaned.length) {
      const delta = sum(orphaned.map(tx => Number(tx.amount || 0) * (tx.type === 'income' ? 1 : -1)));
      defaultAccount.balance = Number(defaultAccount.balance || 0) + delta;
      orphaned.forEach(tx => { tx.accountId = defaultAccount.id; });
    }
    return target;
  }

  function getDefaultAccount() {
    let account = state.accounts.find(item => item.isDefault) || state.accounts[0];
    if (!account) {
      account = { id: uid(), name: 'Основной баланс', type: 'card', purpose: 'general', baseBalance: 0, balance: 0, isDefault: true };
      state.accounts.push(account);
    }
    return account;
  }

  function normalizeState(raw) {
    const base = freshState();
    const result = {
      ...base,
      ...raw,
      version: 14.1,
      profile: { ...base.profile, ...(raw.profile || {}) },
      tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
      weeklyTaskGoals: Array.isArray(raw.weeklyTaskGoals) ? raw.weeklyTaskGoals : [],
      accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
      transactions: Array.isArray(raw.transactions) ? raw.transactions : [],
      obligations: Array.isArray(raw.obligations) ? raw.obligations : [],
      projects: Array.isArray(raw.projects) ? raw.projects : [],
      goals: Array.isArray(raw.goals) ? raw.goals : [],
      habits: Array.isArray(raw.habits) ? raw.habits : [],
      workoutProfile: { ...base.workoutProfile, ...(raw.workoutProfile || {}) },
      bodyLogs: Array.isArray(raw.bodyLogs) ? raw.bodyLogs : [],
      focusItems: Array.isArray(raw.focusItems) ? raw.focusItems : [],
      impulsePurchases: Array.isArray(raw.impulsePurchases) ? raw.impulsePurchases : [],
      clientPipeline: Array.isArray(raw.clientPipeline) ? raw.clientPipeline : [],
      incomeLevers: Array.isArray(raw.incomeLevers) ? raw.incomeLevers : [],
      monthlyReviews: Array.isArray(raw.monthlyReviews) ? raw.monthlyReviews : [],
      appNotifications: Array.isArray(raw.appNotifications) ? raw.appNotifications : [],
      weeklyReviews: Array.isArray(raw.weeklyReviews) ? raw.weeklyReviews : [],
      noteFolders: Array.isArray(raw.noteFolders) && raw.noteFolders.length ? raw.noteFolders : clone(base.noteFolders),
      notes: Array.isArray(raw.notes) ? raw.notes : [],
      history: Array.isArray(raw.history) ? raw.history : [],
      trash: Array.isArray(raw.trash) ? raw.trash : [],
      recurringRules: Array.isArray(raw.recurringRules) ? raw.recurringRules : [],
      customExpenseCategories: Array.isArray(raw.customExpenseCategories) ? raw.customExpenseCategories : [],
      workoutLogs: Array.isArray(raw.workoutLogs) ? raw.workoutLogs : [],
      workoutFavorites: Array.isArray(raw.workoutFavorites) ? raw.workoutFavorites : [],
      lifeMap: Array.isArray(raw.lifeMap) ? raw.lifeMap : [],
      lifeMapOrder: Array.isArray(raw.lifeMapOrder) && raw.lifeMapOrder.length ? raw.lifeMapOrder : clone(base.lifeMapOrder),
      snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : []
    };

    if (!['emerald', 'black', 'graphite', 'light', 'future', 'neonlime'].includes(result.profile.theme)) result.profile.theme = result.profile.theme === 'light' ? 'light' : 'black';
    // V13: пользователь просил отдельную настоящую чёрную тему. Старую выбранную
    // графитовую тему один раз переводим в чёрную, остальные темы сохраняем.
    if (Number(raw.version || 0) < 13 && result.profile.theme === 'graphite') result.profile.theme = 'black';

    result.profile.monthlyIncomeTargets = result.profile.monthlyIncomeTargets && typeof result.profile.monthlyIncomeTargets === 'object' && !Array.isArray(result.profile.monthlyIncomeTargets)
      ? result.profile.monthlyIncomeTargets
      : {};
    const dashboardDefaults = { hero: 'capital', left: 'income', right: 'cushion' };
    const allowedDashboardMetrics = new Set(['capital', 'income', 'cushion']);
    const selectedDashboardMetrics = [result.profile.dashboardHeroMetric, result.profile.dashboardLeftMetric, result.profile.dashboardRightMetric];
    const dashboardIsValid = selectedDashboardMetrics.every(metric => allowedDashboardMetrics.has(metric)) && new Set(selectedDashboardMetrics).size === 3;
    if (!dashboardIsValid) {
      result.profile.dashboardHeroMetric = dashboardDefaults.hero;
      result.profile.dashboardLeftMetric = dashboardDefaults.left;
      result.profile.dashboardRightMetric = dashboardDefaults.right;
    }

    result.tasks = result.tasks.map(task => ({
      projectId: '', project: '', priority: 'medium', due: '', dueTime: '', status: task.done ? 'done' : 'todo', notes: '', repeat: 'none', reminder: 'none', weeklyGoalId: '', isMainForDay: false, postponements: [], createdAt: new Date().toISOString(), completedAt: null,
      ...task,
      status: task.status || (task.done ? 'done' : 'todo')
    }));
    result.accounts = result.accounts.map(account => {
      const normalizedName = String(account?.name || '').trim().toLowerCase();
      const inferredPurpose = /подушк/.test(normalizedName) ? 'cushion' : 'general';
      const purpose = account?.purpose === 'cushion' ? 'cushion' : inferredPurpose;
      return { type: 'card', purpose, baseBalance: null, balance: 0, ...account, purpose, balance: Number(account.balance || 0), baseBalance: Number.isFinite(Number(account.baseBalance)) ? Number(account.baseBalance) : null };
    });
    result.transactions = result.transactions.map(tx => ({ notes: '', accountId: '', category: tx.type === 'income' ? 'other_income' : 'other_expense', necessity: tx.type === 'expense' ? 'unknown' : '', scope: 'personal', projectId: '', createdAt: new Date().toISOString(), ...tx, amount: Number(tx.amount || 0) }));
    result.obligations = result.obligations.map(item => ({ status: 'open', type: 'payment', notes: '', dueDate: '', ...item, amount: Number(item.amount || 0) }));
    result.projects = result.projects.map(project => ({ type: 'client', value: 0, status: 'active', paymentStatus: 'not_due', paymentDate: '', next: '', notes: '', startDate: '', ...project, value: Number(project.value || 0) }));
    result.noteFolders = result.noteFolders.map(folder => ({ id: folder.id || uid(), name: folder.name || 'Без названия', createdAt: folder.createdAt || new Date().toISOString() }));
    result.notes = result.notes.map(note => ({ id: note.id || uid(), folderId: note.folderId || result.noteFolders[0]?.id || 'inbox', title: note.title || 'Без названия', body: note.body || '', tags: note.tags || '', projectId: note.projectId || '', createdAt: note.createdAt || new Date().toISOString(), updatedAt: note.updatedAt || note.createdAt || new Date().toISOString() }));
    result.goals = result.goals.map(goal => ({ unit: '', monthlyPlan: 0, nextAction: '', autoSource: 'none', createdAt: new Date(new Date().getFullYear(), 0, 1).toISOString(), ...goal, current: Number(goal.current || 0), target: Number(goal.target ?? 1) }));
    result.habits = result.habits.map((habit, index) => ({ logs: {}, targetPerWeek: 7, schedule: [1, 2, 3, 4, 5, 6, 0], order: index, pinned: false, color: 'green', ...habit, order: Number.isFinite(Number(habit.order)) ? Number(habit.order) : index }));
    result.habits.sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(a.order || 0) - Number(b.order || 0));
    const allowedLifeTypes = new Set(['travel', 'wish', 'dream', 'goal', 'done']);
    result.lifeMap = result.lifeMap.map((item, index) => ({
      id: item.id || uid(), type: allowedLifeTypes.has(item.type) ? item.type : 'wish', title: item.title || '', category: item.category || '', priority: item.priority || 'medium',
      budget: Number(item.budget || 0), status: item.status || 'idea', why: item.why || '', nextStep: item.nextStep || '', deadline: item.deadline || '', order: Number.isFinite(Number(item.order)) ? Number(item.order) : index, createdAt: item.createdAt || new Date().toISOString(), completedAt: item.completedAt || '', originalType: allowedLifeTypes.has(item.originalType) ? item.originalType : '',
      ...(item.savedAmount !== undefined ? {savedAmount:item.savedAmount} : {})
    })).filter(item => item.title.trim()).sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    result.lifeMapOrder = [...new Set(result.lifeMapOrder.filter(type => allowedLifeTypes.has(type)))];
    ['travel', 'wish', 'dream', 'goal', 'done'].forEach(type => { if (!result.lifeMapOrder.includes(type)) result.lifeMapOrder.push(type); });
    result.history = result.history.slice(0, 12).map(entry => ({ id: entry.id || uid(), label: entry.label || 'Изменение данных', createdAt: entry.createdAt || new Date().toISOString(), snapshot: entry.snapshot || {} }));
    result.trash = result.trash.map(entry => ({ id: entry.id || uid(), collection: entry.collection || '', label: entry.label || 'Удалённая запись', deletedAt: entry.deletedAt || new Date().toISOString(), item: entry.item || {}, related: Array.isArray(entry.related) ? entry.related : [] }));
    result.recurringRules = result.recurringRules.map(rule => ({ id: rule.id || uid(), title: rule.title || 'Регулярная операция', type: rule.type === 'income' ? 'income' : 'expense', amount: Number(rule.amount || 0), category: rule.category || (rule.type === 'income' ? 'salary' : 'subscriptions'), accountId: rule.accountId || '', day: Math.max(1, Math.min(31, Number(rule.day || 1))), enabled: rule.enabled !== false, createdAt: rule.createdAt || new Date().toISOString() }));
    result.customExpenseCategories = result.customExpenseCategories.map(category => ({
      id: String(category.id || `custom_${uid()}`).startsWith('custom_') ? String(category.id || `custom_${uid()}`) : `custom_${category.id || uid()}`,
      name: String(category.name || 'Своя категория').trim().slice(0, 32),
      keywords: Array.isArray(category.keywords) ? category.keywords.map(value => String(value).trim().toLowerCase()).filter(Boolean).slice(0, 30) : [],
      createdAt: category.createdAt || new Date().toISOString()
    })).filter((category, index, list) => category.name && list.findIndex(item => item.id === category.id) === index);
    result.profile.expenseCategoryAliases = result.profile.expenseCategoryAliases && typeof result.profile.expenseCategoryAliases === 'object' ? result.profile.expenseCategoryAliases : {};
    result.workoutProfile = { ...base.workoutProfile, ...(result.workoutProfile || {}), height: Number(result.workoutProfile?.height || base.workoutProfile.height), age: Number(result.workoutProfile?.age || base.workoutProfile.age), weight: Number(result.workoutProfile?.weight || base.workoutProfile.weight), startWeight: Number(result.workoutProfile?.startWeight || result.workoutProfile?.weight || base.workoutProfile.startWeight), targetWeight: Number(result.workoutProfile?.targetWeight || base.workoutProfile.targetWeight) };
    result.bodyLogs = result.bodyLogs.map(log => ({ id: log.id || uid(), date: log.date || todayISO(), weight: Number(log.weight || 0), change: Number(log.change || 0), notes: log.notes || '', createdAt: log.createdAt || new Date().toISOString() })).filter(log => log.weight > 0 || log.change !== 0).sort((a,b)=>(b.date||'').localeCompare(a.date||''));
    result.focusItems = result.focusItems.map(item => ({ id: item.id || uid(), date: item.date || todayISO(), title: item.title || '', priority: item.priority || 'medium', done: Boolean(item.done), createdAt: item.createdAt || new Date().toISOString() })).filter(item => item.title.trim());
    result.impulsePurchases = result.impulsePurchases.map(item => ({ id: item.id || uid(), title: item.title || '', amount: Number(item.amount || 0), reason: item.reason || '', category: item.category || 'comfort', waitDays: Math.max(1, Number(item.waitDays || 3)), status: item.status || 'waiting', createdAt: item.createdAt || new Date().toISOString(), decidedAt: item.decidedAt || '' })).filter(item => item.title.trim());
    result.clientPipeline = result.clientPipeline.map(item => ({ id: item.id || uid(), name: item.name || '', status: item.status || 'lead', potential: Number(item.potential || 0), probability: Math.max(0, Math.min(100, Number(item.probability || 30))), nextAction: item.nextAction || '', nextDate: item.nextDate || '', notes: item.notes || '', createdAt: item.createdAt || new Date().toISOString() })).filter(item => item.name.trim());
    result.incomeLevers = result.incomeLevers.map(item => ({ id: item.id || uid(), title: item.title || '', amount: Number(item.amount || 0), status: item.status || 'planned', nextAction: item.nextAction || '', createdAt: item.createdAt || new Date().toISOString() })).filter(item => item.title.trim());
    result.monthlyReviews = result.monthlyReviews.map(item => ({ id: item.id || uid(), month: item.month || monthKey(new Date()), income: Number(item.income || 0), expense: Number(item.expense || 0), saved: Number(item.saved || 0), lesson: item.lesson || '', repeat: item.repeat || '', stop: item.stop || '', nextFocus: item.nextFocus || '', createdAt: item.createdAt || new Date().toISOString() })).sort((a,b)=>(b.month||'').localeCompare(a.month||''));
    result.appNotifications = result.appNotifications.map(item => ({ id: item.id || uid(), title: item.title || '', dueDate: item.dueDate || todayISO(), done: Boolean(item.done), createdAt: item.createdAt || new Date().toISOString() })).filter(item => item.title.trim());
    result.workoutLogs = result.workoutLogs.map(log => ({ id: log.id || uid(), date: log.date || todayISO(), type: log.type || 'Тренировка', duration: Number(log.duration || 0), effort: Number(log.effort || 0), notes: log.notes || '', createdAt: log.createdAt || new Date().toISOString() }));
    result.workoutFavorites = [...new Set(result.workoutFavorites.map(String))];
    return normalizeAccountLedger(ensureAccountIntegrity(result));
  }

  function migrateState(raw) {
    if (!raw || typeof raw !== 'object') return freshState();
    if (Number(raw.version || 1) >= 2) return normalizeState(raw);

    const migrated = freshState();
    migrated.profile = { ...migrated.profile, ...(raw.profile || {}) };
    migrated.tasks = (raw.tasks || []).map(task => ({
      id: task.id || uid(), title: task.title || '', projectId: '', project: task.project || '', priority: task.priority || 'medium', due: task.due || '', dueTime: '', status: task.done ? 'done' : 'todo', notes: '', repeat: 'none', reminder: 'none', createdAt: new Date().toISOString(), completedAt: task.done ? new Date().toISOString() : null
    }));
    migrated.accounts = (raw.transactions || []).filter(item => item.type === 'balance' || item.type === 'cash').map(item => ({
      id: uid(), name: item.title || (item.type === 'cash' ? 'Наличные' : 'Карта'), type: item.type === 'cash' ? 'cash' : 'card', balance: Number(item.amount || 0)
    }));
    migrated.transactions = (raw.transactions || []).filter(item => item.type === 'expense').map(item => ({
      id: item.id || uid(), title: item.title || 'Расход', type: 'expense', amount: Number(item.amount || 0), date: item.date || todayISO(), category: 'other_expense', accountId: '', notes: ''
    }));
    migrated.obligations = (raw.transactions || []).filter(item => item.type === 'income' || item.type === 'debt').map(item => ({
      id: item.id || uid(), title: item.title || '', type: item.type === 'income' ? 'expected' : 'debt', amount: Number(item.amount || 0), dueDate: item.date || '', status: 'open', notes: ''
    }));
    migrated.projects = (raw.projects || []).map(project => ({ id: project.id || uid(), name: project.name || '', type: 'client', service: '', contact: '', value: Number(project.value || 0), status: project.status || 'active', paymentStatus: 'not_due', debt: 0, paymentDate: project.paymentDate || '', nextContact: '', next: project.next || '', site: '', adBudget: 0, leads: 0, cpl: 0, result: '', notes: '', startDate: '' }));
    migrated.goals = (raw.goals || []).map(goal => ({ id: goal.id || uid(), title: goal.title || '', current: Number(goal.current || 0), target: Number(goal.target ?? 1), deadline: goal.deadline || '', unit: '', monthlyPlan: 0, nextAction: '', autoSource: 'none' }));
    migrated.habits = (raw.habits || []).map(habit => ({ id: habit.id || uid(), title: habit.title || '', logs: habit.logs || {}, targetPerWeek: 7, schedule: [1, 2, 3, 4, 5, 6, 0] }));
    migrated.weeklyReviews = raw.weeklyNotes ? [{ id: uid(), weekStart: localISO(startOfWeek(new Date())), wins: raw.weeklyNotes, income: 0, saved: 0, failures: '', timeLeaks: '', lesson: '', priorities: '', createdAt: new Date().toISOString() }] : [];
    return normalizeState(migrated);
  }

  function loadState() {
    try {
      const saved = safeStorage.getItem(STORAGE_KEY);
      return saved ? migrateState(JSON.parse(saved)) : freshState();
    } catch (error) {
      console.error(error);
      return freshState();
    }
  }

  let state = loadState();
  let lastPersistedState = safeStorage.getItem(STORAGE_KEY);
  if (lastPersistedState === null || isReadableState(lastPersistedState)) {
    if (safeStorage.setItem(STORAGE_KEY, JSON.stringify(state))) lastPersistedState = safeStorage.getItem(STORAGE_KEY);
  }

  function isReadableState(raw) {
    try { const parsed = JSON.parse(raw); return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed)); }
    catch { return false; }
  }
  let currentScreen = 'dashboard';
  let financeTab = 'accounts';
  let taskFilter = 'today';
  let selectedTaskWeekStart = localISO(startOfWeek(new Date()));
  let taskSearch = '';
  let projectFilter = 'active';
  let growthRange = 'month';
  let financeCompareCurrent = `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}`;
  let financeCompareBase = `${new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).getFullYear()}-${pad(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).getMonth() + 1)}`;
  let financeSelectedMonth = financeCompareCurrent;
  let modalAction = null;

  const app = $('#app');
  const modal = $('#modal');
  const modalTitle = $('#modalTitle');
  const modalBody = $('#modalBody');
  const modalForm = $('#modalForm');
  const modalActions = $('#modalActions');
  const modalSubmit = $('#modalSubmit');
  const lockScreen = $('#lockScreen');
  const lockHint = $('#lockHint');
  const lockError = $('#lockError');
  const faceStatus = $('#faceStatus');
  const unlockFaceIdButton = $('#unlockFaceId');
  const unlockPinForm = $('#unlockPinForm');
  const unlockPinInput = $('#unlockPin');


  function stateForHistory(source) {
    const snapshot = clone(source || {});
    delete snapshot.history;
    return snapshot;
  }

  function saveState(options = {}) {
    recalculateAccountBalances();
    state.version = 14.3;
    const previousRaw = safeStorage.getItem(STORAGE_KEY);
    if (options.history !== false && previousRaw) {
      try {
        const previous = JSON.parse(previousRaw);
        const before = JSON.stringify(stateForHistory(previous));
        const after = JSON.stringify(stateForHistory(state));
        if (before !== after) {
          state.history ||= [];
          state.history.unshift({
            id: uid(),
            label: options.label || 'Изменение данных',
            createdAt: new Date().toISOString(),
            snapshot: stateForHistory(previous)
          });
          state.history = state.history.slice(0, 12);
        }
      } catch (error) {
        console.warn('Не удалось сохранить историю изменения', error);
      }
    }
    if (options.snapshot !== false) recordSnapshot();
    const saved = safeStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (saved) lastPersistedState = safeStorage.getItem(STORAGE_KEY);
    return saved;
  }

  function applyTheme() {
    const tone = ['black','emerald','neonlime'].includes(state.profile.theme) ? state.profile.theme : 'emerald';
    document.documentElement.dataset.theme = 'emerald';
    document.documentElement.dataset.aosTone = tone;
    $('meta[name="theme-color"]')?.setAttribute('content', '#010604');
  }


  // Apply validated Google operation changes to the real app state, not just storage.
  function buildSheetTransactions(current, accountRows, rows, trash){
  const out=current.map(t=>({...t})), ids=new Map(out.map((t,i)=>[String(t.id),i]));
  const deleted=new Set((trash||[]).filter(t=>t.collection==='transactions').map(t=>String(t.item?.id)));
  for(const row of rows){
    const [id,date,kind,title,amount,category,accountName,necessity,scope,createdAt]=row;
    if(deleted.has(String(id)))throw Error('Операция находится в корзине устройства: '+id);
    if(typeof id!=='string'||!id.trim()||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date||!['Доход','Расход'].includes(kind)||typeof title!=='string'||!title.trim()||typeof amount!=='number'||!Number.isFinite(amount)||amount<=0||typeof category!=='string'||!category.trim()||typeof accountName!=='string'||!accountName.trim()||typeof createdAt!=='string'||!Number.isFinite(Date.parse(createdAt)))throw Error('Проверь поля операции '+id+' в Google Таблицах.');
    const matches=accountRows.remote.filter(a=>String(a[1])===accountName);
    const local=accountRows.local.filter(a=>a.name===accountName);
    if(matches.length!==1||local.length!==1||String(matches[0][0])!==String(local[0].id))throw Error('Не удалось однозначно сопоставить счёт операции '+id+'.');
    const index=ids.get(id);
    const item={notes:'',projectId:'',...(index===undefined?{}:out[index]),id,date,type:kind==='Доход'?'income':'expense',title,amount,category,accountId:local[0].id,necessity:String(necessity??''),scope:String(scope??''),createdAt};
    if(index===undefined){ids.set(id,out.length);out.push(item);}else out[index]=item;
  }
  return out;
}
  window.AlexanderSheetsImportOperations = (rows, remoteAccounts) => {
    if (!rows.length) return 0;
    if (modal.open) throw Error('Заверши редактирование операции перед синхронизацией.');
    const previousState=state;
    const transactions=buildSheetTransactions(state.transactions,{local:state.accounts,remote:remoteAccounts},rows,state.trash);
    state={...state,transactions,accounts:state.accounts.map(a=>({...a})),history:[...(state.history||[])]};
    if(!saveState({label:'Импорт операций Google Sheets',snapshot:false})){
      state=previousState;
      throw Error('Не удалось сохранить импорт на устройстве. Таблица не изменена.');
    }
    render();
    return rows.length;
  };

  // Weight journal sync: Google rows are canonical; unsynced local entries are retained.
  window.AlexanderSheetsBodyLogs = () => state.bodyLogs.map(log => ({...log}));
  window.AlexanderSheetsImportBodyLogs = rows => {
    const bodyProfileOpen=modal.open && modalTitle.textContent==='Параметры тела';
    if (modal.open && !bodyProfileOpen) return false;
    const updateWeightField=weight=>{const field=document.getElementById('aosCurrentBodyWeight');if(field)field.value=weight>0?String(weight).replace('.',','):'';};
    const key = log => String(log.date) + '|' + String(Number(log.weight));
    const remoteKeys = new Set(rows.map(key));
    const pending = state.bodyLogs.filter(log => !String(log.id).startsWith('sheets-weight:') && !remoteKeys.has(key(log)));
    const remote = rows.map(log => {
      const existing = state.bodyLogs.find(item => key(item) === key(log));
      return {...log, id:'sheets-weight:' + key(log), createdAt:existing?.createdAt || log.date+'T12:00:00.000Z'};
    });
    const logs = [...remote.slice().reverse(),...pending].sort((a,b)=>b.date.localeCompare(a.date));
    const weight = logs[0]?.weight || state.workoutProfile.weight;
    if (JSON.stringify(logs) === JSON.stringify(state.bodyLogs) && weight === state.workoutProfile.weight) {if(bodyProfileOpen)updateWeightField(logs[0]?.weight||0);return true;}
    const previous = state;
    state = {...state,bodyLogs:logs,workoutProfile:{...state.workoutProfile,weight},accounts:state.accounts.map(a=>({...a}))};
    if (!saveState({history:false,snapshot:false})) {state=previous;return false;}
    if(bodyProfileOpen)updateWeightField(logs[0]?.weight||0);
    else if (currentScreen === 'growth') render();
    return true;
  };

  // Explicit user-approved goal imports; keep local-only goals and local metadata.
  window.AlexanderSheetsImportGoals = rows => {
    if (modal.open) throw Error('Закрой форму редактирования перед импортом целей.');
    const old = state;
    const goals = state.goals.map(goal => ({...goal}));
    const ids = new Map(goals.map((goal,i) => [String(goal.id),i]));
    const deleted = new Set((state.trash || []).filter(row => row.collection === 'goals').map(row => String(row.item?.id)));
    const seen = new Set();
    for (const row of rows) {
      const [id,title,current,target,deadline,unit,nextAction] = row;
      if (typeof id !== 'string' || !id.trim() || seen.has(id) || deleted.has(id) ||
          typeof title !== 'string' || !title.trim() || typeof current !== 'number' || !Number.isFinite(current) ||
          typeof target !== 'number' || !Number.isFinite(target) || target <= 0 ||
          (deadline && (typeof deadline !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(deadline) || !Number.isFinite(Date.parse(deadline)) || new Date(deadline+'T00:00:00Z').toISOString().slice(0,10)!==deadline)) ||
          (unit && typeof unit !== 'string') || (nextAction && typeof nextAction !== 'string'))
        throw Error('Проверь поля цели «' + String(title || id) + '» в Google Таблицах. Импорт остановлен.');
      seen.add(id);
      const index = ids.get(id);
      if (index === undefined && goals.some(goal => String(goal.title).trim().toLocaleLowerCase('ru') === title.trim().toLocaleLowerCase('ru')))
        throw Error('Есть цель с таким же названием и другим ID: «' + title + '». Сначала сопоставь записи.');
      const prior = index === undefined ? {} : goals[index];
      const item = {monthlyPlan:0,autoSource:'none',createdAt:new Date().toISOString(),...prior,id,title,current,target,deadline:deadline||'',unit:unit||'',nextAction:nextAction||''};
      if (index === undefined) { ids.set(id,goals.length);goals.push(item); } else goals[index]=item;
    }
    // A durable separate backup is required before modifying local goals.
    try { localStorage.setItem('aos_goals_before_sheet_import',JSON.stringify({at:new Date().toISOString(),goals:state.goals})); }
    catch (_) { throw Error('Не удалось сохранить резервную копию целей. Импорт остановлен.'); }
    state={...state,goals,accounts:state.accounts.map(a=>({...a})),history:[...(state.history||[])]};
    if(!saveState({label:'Импорт целей Google Sheets',snapshot:false})) {
      state=old;
      throw Error('Не удалось сохранить импорт целей на устройстве.');
    }
    render();
    return rows.length;
  };

  function collectionTitle(collection) {
    return ({
      tasks: 'Задача', transactions: 'Операция', obligations: 'Платёж', projects: 'Проект',
      goals: 'Цель', habits: 'Привычка', weeklyReviews: 'Недельный разбор', notes: 'Заметка',
      workoutLogs: 'Тренировка', recurringRules: 'Регулярная операция', lifeMap: 'Life Map'
    })[collection] || 'Запись';
  }

  function itemTitle(collection, item) {
    return item?.title || item?.name || item?.type || collectionTitle(collection);
  }

  function pushToTrash(collection, item, related = []) {
    state.trash ||= [];
    state.trash.unshift({
      id: uid(), collection, label: itemTitle(collection, item), deletedAt: new Date().toISOString(),
      item: clone(item), related: clone(related)
    });
    state.trash = state.trash.slice(0, 100);
  }

  function restoreTrashEntry(id) {
    const entry = state.trash.find(item => item.id === id);
    if (!entry) return;
    const collection = entry.collection;
    state[collection] ||= [];
    const added = !state[collection].some(item => item.id === entry.item.id);
    if (added) state[collection].push(clone(entry.item));
    if (collection === 'transactions' && added) applyTransactionToAccount(entry.item, 1);
    if (collection === 'projects' && entry.related?.length) {
      entry.related.forEach(transaction => {
        if (!state.transactions.some(item => item.id === transaction.id)) {
          state.transactions.push(clone(transaction));
          applyTransactionToAccount(transaction, 1);
        }
      });
    }
    state.trash = state.trash.filter(item => item.id !== id);
    saveState({ label: `Восстановлено: ${entry.label}` });
    render();
    toast('Запись восстановлена');
  }

  function deleteTrashEntry(id) {
    const entry = state.trash.find(item => item.id === id);
    if (!entry || !confirm(`Удалить «${entry.label}» окончательно?`)) return;
    state.trash = state.trash.filter(item => item.id !== id);
    saveState({ label: `Окончательно удалено: ${entry.label}` });
    openTrashManager();
  }

  function openTrashManager() {
    const rows = (state.trash || []).slice().sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''));
    openModal('Корзина', `
      <div class="utility-intro"><b>Удалённые записи хранятся локально</b><p>Их можно вернуть вместе со связанными данными. Окончательное удаление отменить нельзя.</p></div>
      <div class="utility-list">${rows.length ? rows.map(entry => `
        <div class="utility-row">
          <div><b>${escapeHtml(entry.label)}</b><small>${collectionTitle(entry.collection)} · ${longDateText((entry.deletedAt || '').slice(0,10))}</small></div>
          <div class="utility-actions"><button type="button" class="mini-action restore-trash" data-id="${entry.id}">Вернуть</button><button type="button" class="mini-action danger delete-trash" data-id="${entry.id}">Удалить</button></div>
        </div>`).join('') : empty('Корзина пуста.')}</div>
    `, null, { hideActions: true });
    $$('.restore-trash', modalBody).forEach(button => button.addEventListener('click', () => restoreTrashEntry(button.dataset.id)));
    $$('.delete-trash', modalBody).forEach(button => button.addEventListener('click', () => deleteTrashEntry(button.dataset.id)));
  }

  function undoLastChange() {
    const entry = state.history?.[0];
    if (!entry?.snapshot) {
      toast('История изменений пуста');
      return;
    }
    if (!confirm(`Вернуть состояние до изменения «${entry.label}»?`)) return;
    const remaining = state.history.slice(1);
    const restored = normalizeState(clone(entry.snapshot));
    restored.history = remaining;
    state = restored;
    saveState({ history: false, snapshot: false });
    render();
    toast('Последнее изменение отменено');
  }

  function openHistoryManager() {
    const rows = state.history || [];
    openModal('История изменений', `
      <div class="utility-intro"><b>Последние ${rows.length} изменений</b><p>История хранится только на этом устройстве и ограничена 12 состояниями.</p></div>
      ${rows.length ? `<button class="btn primary full" type="button" id="undoLatestChange">Отменить последнее изменение</button>` : ''}
      <div class="utility-list">${rows.length ? rows.map((entry, index) => `<div class="utility-row"><div><b>${escapeHtml(entry.label)}</b><small>${new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(entry.createdAt))}</small></div><span class="utility-index">${index + 1}</span></div>`).join('') : empty('Изменений для восстановления пока нет.')}</div>
    `, null, { hideActions: true });
    $('#undoLatestChange')?.addEventListener('click', () => { closeModal(); undoLastChange(); });
  }

  function transactionFingerprint(tx) {
    return [tx.type, tx.date, Math.round(Number(tx.amount || 0) * 100), tx.category, String(tx.title || '').trim().toLowerCase(), tx.accountId || ''].join('|');
  }

  function findDuplicateTransaction(candidate, excludeId = '') {
    const fingerprint = transactionFingerprint(candidate);
    return state.transactions.find(item => item.id !== excludeId && transactionFingerprint(item) === fingerprint);
  }

  function confirmTransactionNotDuplicate(candidate, excludeId = '') {
    const duplicate = findDuplicateTransaction(candidate, excludeId);
    if (!duplicate) return true;
    return confirm(`Похожая операция уже существует: «${duplicate.title}», ${money(duplicate.amount)}, ${longDateText(duplicate.date)}. Добавить ещё одну?`);
  }

  function createCustomExpenseCategory(nameValue, keywordsValue = '') {
    const name = String(nameValue || '').trim().replace(/\s+/g, ' ').slice(0, 32);
    if (name.length < 2) throw new Error('Название категории должно содержать минимум 2 символа.');
    const duplicate = expenseCategoryList().find(([, label]) => normalizeExpenseText(label) === normalizeExpenseText(name));
    if (duplicate) return duplicate[0];
    const keywords = String(keywordsValue || '')
      .split(/[,;\n]/)
      .map(value => normalizeExpenseText(value))
      .filter(Boolean)
      .slice(0, 30);
    const category = { id: `custom_${uid()}`, name, keywords: [...new Set([name, ...keywords])], createdAt: new Date().toISOString() };
    state.customExpenseCategories.push(category);
    saveState();
    return category.id;
  }

  function deleteCustomExpenseCategory(categoryId) {
    const category = customExpenseCategoryById(categoryId);
    if (!category) return false;
    const usage = state.transactions.filter(transaction => transaction.category === categoryId).length + state.recurringRules.filter(rule => rule.category === categoryId).length;
    if (!confirm(usage ? `Категория «${category.name}» используется в ${usage} записях. Перенести их в «Другое» и удалить категорию?` : `Удалить категорию «${category.name}»?`)) return false;
    state.transactions.forEach(transaction => { if (transaction.category === categoryId) transaction.category = 'other_expense'; });
    state.recurringRules.forEach(rule => { if (rule.category === categoryId) rule.category = 'other_expense'; });
    state.obligations.forEach(item => { if (item.category === categoryId) item.category = 'other_expense'; });
    state.customExpenseCategories = state.customExpenseCategories.filter(item => item.id !== categoryId);
    if (state.profile.lastExpenseCategory === categoryId) state.profile.lastExpenseCategory = 'other_expense';
    delete state.profile.expenseCategoryAliases?.[categoryId];
    saveState();
    return true;
  }

  function recurringDueDate(rule, key = monthKey(new Date())) {
    const { start, end } = monthRange(key);
    const day = Math.min(end.getDate(), Math.max(1, Number(rule.day || 1)));
    return localISO(new Date(start.getFullYear(), start.getMonth(), day));
  }

  function ensureRecurringObligations() {
    const key = monthKey(new Date());
    let created = false;
    (state.recurringRules || []).filter(rule => rule.enabled !== false && Number(rule.amount || 0) > 0).forEach(rule => {
      const exists = state.obligations.some(item => item.recurringRuleId === rule.id && item.recurringMonth === key);
      if (exists) return;
      state.obligations.push({
        id: uid(), title: rule.title, type: rule.type === 'income' ? 'expected' : 'payment', amount: Number(rule.amount),
        dueDate: recurringDueDate(rule, key), status: 'open', notes: 'Создано по регулярному правилу',
        recurringRuleId: rule.id, recurringMonth: key, accountId: rule.accountId || '', category: rule.category || ''
      });
      created = true;
    });
    if (created) saveState({ history: false, snapshot: false });
  }

  function recurringRuleItem(rule) {
    return `<div class="utility-row"><div><b>${escapeHtml(rule.title)}</b><small>${rule.type === 'income' ? 'Доход' : 'Расход'} · ${money(rule.amount)} · каждый месяц ${rule.day}-го числа</small></div><div class="utility-actions"><button type="button" class="mini-action edit-rule" data-id="${rule.id}">Изменить</button><button type="button" class="mini-action danger delete-rule" data-id="${rule.id}">Удалить</button></div></div>`;
  }

  function openRecurringRules() {
    ensureRecurringObligations();
    openModal('Регулярные операции', `
      <p class="ios-tool-note">Правила создают запланированные платежи и поступления. Суммы учитываются после подтверждения.</p>
      <button class="btn primary full" type="button" id="addRecurringRule">+ Добавить правило</button>
      <div class="utility-list">${state.recurringRules.length ? state.recurringRules.map(recurringRuleItem).join('') : '<p class="ios-tool-note">Регулярных правил пока нет.</p>'}</div>
    `, null, { hideActions: true, dialogClass: 'ios-finance-tool-dialog' });
    $('#addRecurringRule')?.addEventListener('click', () => openRecurringRuleModal());
    $$('.edit-rule', modalBody).forEach(button => button.addEventListener('click', () => openRecurringRuleModal(state.recurringRules.find(item => item.id === button.dataset.id))));
    $$('.delete-rule', modalBody).forEach(button => button.addEventListener('click', () => {
      const rule = state.recurringRules.find(item => item.id === button.dataset.id);
      if (!rule || !confirm(`Удалить правило «${rule.title}»? Уже созданные платежи останутся.`)) return;
      pushToTrash('recurringRules', rule);
      state.recurringRules = state.recurringRules.filter(item => item.id !== rule.id);
      saveState({ label: `Удалено правило: ${rule.title}` });
      openRecurringRules();
    }));
  }

  function openRecurringRuleModal(item = null) {
    openModal(item ? 'Изменить правило' : 'Новое регулярное правило', `
      <div class="field"><label>Название</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Например, зарплата или интернет"></div>
      <div class="form-grid"><div class="field"><label>Тип</label><select name="type" id="recurringType"><option value="expense" ${item?.type !== 'income' ? 'selected' : ''}>Расход</option><option value="income" ${item?.type === 'income' ? 'selected' : ''}>Доход</option></select></div><div class="field"><label>Сумма, ₽</label><input name="amount" type="number" min="1" step="0.01" required value="${item?.amount ?? ''}"></div></div>
      <div class="form-grid"><div class="field"><label>День месяца</label><input name="day" type="number" min="1" max="31" value="${item?.day ?? 1}"></div><div class="field"><label>Счёт</label><select name="accountId">${accountOptions(item?.accountId || '')}</select></div></div>
      <div class="field"><label>Категория</label><select name="category" id="recurringCategory">${categoryOptions(item?.type === 'income' ? 'income' : 'expense', item?.category || (item?.type === 'income' ? 'salary' : 'subscriptions'))}</select></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.amount = Number(data.amount || 0); data.day = Math.max(1, Math.min(31, Number(data.day || 1))); data.enabled = true;
      if (!data.title.trim() || data.amount <= 0) return false;
      if (item) Object.assign(item, data); else state.recurringRules.push({ id: uid(), ...data, createdAt: new Date().toISOString() });
      setTimeout(ensureRecurringObligations, 0);
      return true;
    });
    $('#recurringType')?.addEventListener('change', event => { $('#recurringCategory').innerHTML = categoryOptions(event.target.value, event.target.value === 'income' ? 'salary' : 'subscriptions'); });
  }

  function calendarDayData(iso) {
    return {
      income: sum(state.transactions.filter(tx => tx.type === 'income' && tx.date === iso).map(tx => tx.amount)),
      expense: sum(state.transactions.filter(tx => tx.type === 'expense' && tx.date === iso).map(tx => tx.amount)),
      obligations: state.obligations.filter(item => item.status === 'open' && item.dueDate === iso)
    };
  }

  function financialCalendarMarkup(key) {
    const { start, end } = monthRange(key);
    const firstOffset = (start.getDay() || 7) - 1;
    const cells = [];
    for (let i = 0; i < firstOffset; i += 1) cells.push('<div class="calendar-cell empty"></div>');
    for (let day = 1; day <= end.getDate(); day += 1) {
      const iso = localISO(new Date(start.getFullYear(), start.getMonth(), day));
      const data = calendarDayData(iso);
      cells.push(`<button type="button" class="calendar-cell ${iso === todayISO() ? 'today' : ''}" data-calendar-day="${iso}" aria-label="${escapeHtml(longDateText(iso))}" aria-pressed="false"><b>${day}</b><div>${data.income ? `<span class="cal-income">+${shortMoney(data.income)}</span>` : ''}${data.expense ? `<span class="cal-expense">−${shortMoney(data.expense)}</span>` : ''}${data.obligations.length ? `<i>${data.obligations.length}</i>` : ''}</div></button>`);
    }
    return `<div class="calendar-weekdays">${['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(day => `<span>${day}</span>`).join('')}</div><div class="finance-calendar">${cells.join('')}</div><div id="calendarDayDetails" class="calendar-day-details" aria-live="polite"><span>Нажми на день, чтобы увидеть детали.</span></div>`;
  }

  function openFinancialCalendar(key = financeSelectedMonth) {
    openModal('Финансовый календарь', `
      <label class="field">Месяц<input id="calendarMonth" type="month" value="${escapeHtml(key)}"></label>
      <div id="calendarBody">${financialCalendarMarkup(key)}</div>
      <div class="calendar-legend"><span class="cal-income">Доход</span><span class="cal-expense">Расход</span><span class="cal-obligation">Платёж</span></div>
    `, null, { hideActions: true, dialogClass: 'ios-finance-tool-dialog' });
    const bind = () => {
      $$('.calendar-cell[data-calendar-day]', modalBody).forEach(button => button.addEventListener('click', () => {
        $$('.calendar-cell[aria-pressed]', modalBody).forEach(cell => cell.setAttribute('aria-pressed', String(cell === button)));
        const iso = button.dataset.calendarDay;
        const data = calendarDayData(iso);
        const operations = state.transactions.filter(tx => tx.date === iso);
        const details = $('#calendarDayDetails');
        details.innerHTML = `<h3>${longDateText(iso)}</h3><div class="calendar-summary"><span>Доход <b class="positive">${money(data.income)}</b></span><span>Расход <b class="negative">${money(data.expense)}</b></span></div>${operations.length ? operations.map(tx => `<div class="calendar-op"><span>${escapeHtml(tx.title)}</span><b class="${tx.type === 'income' ? 'positive' : 'negative'}">${tx.type === 'income' ? '+' : '−'}${money(tx.amount)}</b></div>`).join('') : '<p>Операций нет.</p>'}${data.obligations.map(item => `<div class="calendar-op planned"><span>${escapeHtml(item.title)}</span><b>${money(item.amount)}</b></div>`).join('')}`;
      }));
    };
    bind();
    $('#calendarMonth')?.addEventListener('change', event => { if (!event.target.value) return; const body = $('#calendarBody'); body.innerHTML = financialCalendarMarkup(event.target.value); bind(); });
  }

  function storageSizeBytes() {
    return new Blob([safeStorage.getItem(STORAGE_KEY) || '']).size;
  }

  function buildDiagnostics() {
    const checks = [];
    const ids = [];
    ['tasks','accounts','transactions','obligations','projects','goals','habits','notes','recurringRules','customExpenseCategories','workoutLogs','bodyLogs','focusItems','impulsePurchases','clientPipeline','incomeLevers','monthlyReviews','appNotifications'].forEach(collection => (state[collection] || []).forEach(item => ids.push(`${collection}:${item.id}`)));
    const idValues = ids.map(value => value.split(':').slice(1).join(':'));
    const duplicateIds = idValues.filter((id, index) => idValues.indexOf(id) !== index);
    const duplicateTransactions = [];
    const seen = new Map();
    state.transactions.forEach(tx => { const fp = transactionFingerprint(tx); if (seen.has(fp)) duplicateTransactions.push(tx); else seen.set(fp, tx); });
    const accountIds = new Set(state.accounts.map(item => item.id));
    const orphanTransactions = state.transactions.filter(tx => !accountIds.has(tx.accountId));
    const invalidTransactions = state.transactions.filter(tx => !Number.isFinite(Number(tx.amount)) || Number(tx.amount) <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(tx.date || ''));
    const invalidGoals = state.goals.filter(goal => Number(goal.target || 0) <= 0);
    const staleBackup = !state.profile.lastBackup || (Date.now() - new Date(state.profile.lastBackup).getTime()) > 14 * 86400000;
    const add = (name, ok, detail, severity = 'warning') => checks.push({ name, ok, detail, severity });
    add('Уникальные идентификаторы', !duplicateIds.length, duplicateIds.length ? `Повторов: ${duplicateIds.length}` : 'Дубликатов ID нет', 'danger');
    add('Связи операций со счетами', !orphanTransactions.length, orphanTransactions.length ? `Без счёта: ${orphanTransactions.length}` : 'Все операции связаны со счетами', 'danger');
    add('Корректность операций', !invalidTransactions.length, invalidTransactions.length ? `Ошибок: ${invalidTransactions.length}` : 'Суммы и даты корректны', 'danger');
    add('Защита от дублей', !duplicateTransactions.length, duplicateTransactions.length ? `Похожих операций: ${duplicateTransactions.length}` : 'Повторяющихся операций не найдено');
    add('Цели', !invalidGoals.length, invalidGoals.length ? `Целей с ошибкой: ${invalidGoals.length}` : 'Все цели имеют корректную сумму');
    add('Резервная копия', !staleBackup, staleBackup ? 'Копия старше 14 дней или ещё не создавалась' : `Последняя: ${longDateText(state.profile.lastBackup)}`);
    add('Размер локальной базы', storageSizeBytes() < 4_000_000, `${numberText(storageSizeBytes() / 1024)} КБ`, storageSizeBytes() < 4_000_000 ? 'ok' : 'danger');
    return { checks, duplicateTransactions, orphanTransactions, invalidTransactions, score: Math.round(checks.filter(check => check.ok).length / checks.length * 100) };
  }

  function runSelfTests() {
    const tests = [];
    const test = (name, fn) => { try { const result = fn(); tests.push({ name, ok: result !== false, detail: result === false ? 'Не пройден' : 'Пройден' }); } catch (error) { tests.push({ name, ok: false, detail: error.message }); } };
    test('Структура состояния', () => ['tasks','accounts','transactions','projects','goals','habits','history','trash','recurringRules','customExpenseCategories','workoutLogs','bodyLogs','focusItems','impulsePurchases','clientPipeline','incomeLevers','monthlyReviews','appNotifications'].every(key => Array.isArray(state[key])));
    test('Основной счёт существует', () => Boolean(getDefaultAccount()?.id));
    test('Финансовая аналитика', () => Number.isFinite(getFinanceAnalytics().capital));
    test('Экспортируемая копия', () => validateBackupData(extractBackupData(createBackupPayload(state))));
    test('Календарный диапазон', () => monthRange(monthKey(new Date())).end >= monthRange(monthKey(new Date())).start);
    test('План тренировок', () => workoutPlan(state.workoutProfile).length >= 2);
    test('Темы интерфейса', () => ['emerald','black','graphite','light','future','neonlime'].includes(state.profile.theme));
    test('Уникальность счетов', () => new Set(state.accounts.map(item => item.id)).size === state.accounts.length);
    test('Баланс счетов совпадает с операциями', () => state.accounts.every(account => Math.abs(Number(account.balance || 0) - (Number(account.baseBalance || 0) + accountLedgerDelta(state, account.id))) < 0.01));
    test('Категории расходов', () => new Set(expenseCategoryList().map(([id]) => id)).size === expenseCategoryList().length);
    test('Безопасное восстановление', () => Boolean(normalizeState(clone(state)).accounts.length));
    return tests;
  }

  function openDiagnostics() {
    const diagnostics = buildDiagnostics();
    const tests = runSelfTests();
    state.profile.lastDiagnosticsAt = new Date().toISOString();
    saveState({ history: false, snapshot: false });
    openModal('Диагностика системы', `
      <div class="diagnostic-score"><strong>${diagnostics.score}%</strong><span>состояние базы</span></div>
      <div class="diagnostic-list">${diagnostics.checks.map(check => `<div class="diagnostic-row ${check.ok ? 'ok' : check.severity}"><i>${check.ok ? '✓' : '!'}</i><span><b>${escapeHtml(check.name)}</b><small>${escapeHtml(check.detail)}</small></span></div>`).join('')}</div>
      <details class="card self-tests"><summary>Автоматические тесты <b>${tests.filter(test => test.ok).length}/${tests.length}</b></summary>${tests.map(test => `<div class="test-row ${test.ok ? 'ok' : 'bad'}"><span>${test.ok ? '✓' : '×'} ${escapeHtml(test.name)}</span><small>${escapeHtml(test.detail)}</small></div>`).join('')}</details>
      ${diagnostics.duplicateTransactions.length ? `<button type="button" class="btn secondary full" id="reviewDuplicates">Показать возможные дубли</button>` : ''}
    `, null, { hideActions: true });
    $('#reviewDuplicates')?.addEventListener('click', () => {
      modalBody.innerHTML = `<div class="utility-list">${diagnostics.duplicateTransactions.map(transactionItem).join('')}</div>`;
      $$('.delete-transaction', modalBody).forEach(button => button.addEventListener('click', () => deleteTransaction(button.dataset.id)));
    });
  }

  function workoutLogItem(log) {
    return `<div class="utility-row"><div><b>${escapeHtml(log.type)}</b><small>${longDateText(log.date)} · ${log.duration} мин · нагрузка ${log.effort}/5${log.notes ? ` · ${escapeHtml(log.notes)}` : ''}</small></div><button type="button" class="mini-action danger delete-workout-log" data-id="${log.id}">Удалить</button></div>`;
  }

  function openWorkoutJournal() {
    const logs = state.workoutLogs.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    openModal('Журнал тренировок', `
      <div class="workout-log-form">
        <div class="form-grid"><div class="field"><label>Дата</label><input id="workoutLogDate" type="date" value="${todayISO()}"></div><div class="field"><label>Продолжительность</label><input id="workoutLogDuration" type="number" min="5" max="240" value="45"></div></div>
        <div class="form-grid"><div class="field"><label>Тип</label><select id="workoutLogType"><option>Силовая тренировка</option><option>Кардио</option><option>Мобильность</option><option>Восстановление</option><option>Другое</option></select></div><div class="field"><label>Нагрузка 1–5</label><input id="workoutLogEffort" type="number" min="1" max="5" value="3"></div></div>
        <div class="field"><label>Комментарий</label><input id="workoutLogNotes" placeholder="Что получилось, самочувствие"></div>
        <button type="button" class="btn primary full" id="saveWorkoutLog">Записать тренировку</button>
      </div>
      <div class="utility-list workout-log-list">${logs.length ? logs.map(workoutLogItem).join('') : empty('Журнал пока пуст. Запишите первую тренировку.')}</div>
    `, null, { hideActions: true });
    $('#saveWorkoutLog')?.addEventListener('click', () => {
      const log = { id: uid(), date: $('#workoutLogDate').value || todayISO(), duration: Math.max(5, Number($('#workoutLogDuration').value || 45)), type: $('#workoutLogType').value, effort: Math.max(1, Math.min(5, Number($('#workoutLogEffort').value || 3))), notes: $('#workoutLogNotes').value.trim(), createdAt: new Date().toISOString() };
      state.workoutLogs.push(log);
      const habit = state.habits.find(item => /спорт|трен/i.test(item.title));
      if (habit) { habit.logs ||= {}; habit.logs[log.date] = true; }
      saveState({ label: `Записана тренировка: ${log.type}` });
      openWorkoutJournal();
    });
    $$('.delete-workout-log', modalBody).forEach(button => button.addEventListener('click', () => removeItem('workoutLogs', button.dataset.id, { reopen: 'workoutJournal' })));
  }

  function weeklyReviewDraft() {
    const weekStart = startOfWeek(new Date());
    const weekEnd = endOfWeek(new Date());
    const income = sumTransactions('income', weekStart, weekEnd);
    const expense = sumTransactions('expense', weekStart, weekEnd);
    const taskStats = taskWeekStats(new Date(), false);
    const completedTasks = state.tasks.filter(task => task.completedAt && new Date(task.completedAt) >= weekStart && new Date(task.completedAt) <= weekEnd).slice(0, 5);
    const activeProjects = state.projects.filter(project => ['active','growth'].includes(project.status));
    return {
      weekStart: localISO(weekStart), income, saved: Math.max(0, income - expense),
      wins: completedTasks.length ? `Выполнено задач: ${taskStats.done}. Ключевые: ${completedTasks.map(task => task.title).join('; ')}.` : `Выполнено задач: ${taskStats.done}.`,
      failures: taskStats.total > taskStats.done ? `Не завершено задач: ${taskStats.total - taskStats.done}.` : 'Критичных незавершённых задач нет.',
      timeLeaks: 'Заполни вручную: где было больше всего отвлечений или лишних действий?',
      lesson: `Доход недели ${money(income)}, расходы ${money(expense)}. Активных проектов: ${activeProjects.length}.`,
      priorities: activeProjects.slice(0,3).map(project => project.next || `Определить следующий шаг по проекту «${project.name}»`).join('\n') || 'Определить 3 главных результата следующей недели.'
    };
  }

  function openAutoWeeklyReview() {
    openReviewModal(null, weeklyReviewDraft());
  }

  function transactionsInRange(type, start, end) {
    return state.transactions.filter(tx => tx.type === type && dateInRange(tx.date, start, end));
  }

  function sumTransactions(type, start, end) {
    return sum(transactionsInRange(type, start, end).map(tx => tx.amount));
  }

  function openObligations(type = null) {
    return state.obligations.filter(item => item.status === 'open' && (!type || item.type === type));
  }

  function isCushionAccount(account) {
    if (!account) return false;
    const purpose = String(account.purpose || '').trim().toLowerCase();
    const normalizedName = String(account.name || '').trim().toLowerCase().replace(/ё/g, 'е');
    return purpose === 'cushion' || /(^|\s)(финансовая\s+)?подушк/.test(normalizedName);
  }

  function getCushionAccounts() {
    return state.accounts.filter(isCushionAccount);
  }

  function getCushionBalance() {
    // Важно: здесь нет fallback на общий капитал, ликвидные средства или основной счёт.
    // На главной показывается только сумма счетов, помеченных как «Финансовая подушка»
    // или содержащих слово «Подушка» в названии.
    return sum(getCushionAccounts().map(account => Number(account.balance || 0)));
  }

  function getFinanceAnalytics(selectedMonthKey = null) {
    const now = new Date();
    const selectedKey = selectedMonthKey || monthKey(now);
    const { start: monthStart, end: monthEndRange } = monthRange(selectedKey);
    const isCurrentMonth = selectedKey === monthKey(now);
    const currentEnd = isCurrentMonth ? endOfToday(now) : monthEndRange;
    const weekStart = startOfWeek(now);
    const todayEnd = endOfToday(now);
    const weekDayIndex = (now.getDay() || 7) - 1;
    const previousWeekStart = addDays(weekStart, -7);
    const previousWeekEnd = endOfToday(addDays(previousWeekStart, weekDayIndex));
    const previousMonthDate = new Date(monthStart.getFullYear(), monthStart.getMonth() - 1, 1);
    const previousMonthStart = startOfMonth(previousMonthDate);
    const previousMonthLastDay = endOfMonth(previousMonthDate).getDate();
    const comparableDay = isCurrentMonth ? Math.min(now.getDate(), previousMonthLastDay) : previousMonthLastDay;
    const previousMonthEnd = endOfToday(new Date(previousMonthDate.getFullYear(), previousMonthDate.getMonth(), comparableDay));

    const assets = sum(state.accounts.map(account => account.balance));
    const investment = sum(state.accounts.filter(account => account.type === 'investment').map(account => account.balance));
    const liquid = sum(state.accounts.filter(account => account.type !== 'investment').map(account => account.balance));
    const cushion = getCushionBalance();
    const debt = sum(openObligations('debt').map(item => item.amount));
    const expected = sum(openObligations('expected').map(item => item.amount));
    const upcomingPayments = sum(openObligations().filter(item => item.type !== 'expected' && item.dueDate && dateInRange(item.dueDate, startOfDay(now), endOfToday(addDays(now, 30)))).map(item => item.amount));
    const capital = assets - debt;
    const liquidReserve = sum(getCushionAccounts().filter(account => account.type !== 'investment').map(account => account.balance));
    const freeBalance = liquid - liquidReserve - upcomingPayments;
    const weekExpense = sumTransactions('expense', weekStart, todayEnd);
    const previousWeekExpense = sumTransactions('expense', previousWeekStart, previousWeekEnd);
    const monthExpense = sumTransactions('expense', monthStart, currentEnd);
    const previousMonthExpense = sumTransactions('expense', previousMonthStart, previousMonthEnd);
    const monthIncome = sumTransactions('income', monthStart, currentEnd);
    const previousMonthIncome = sumTransactions('income', previousMonthStart, previousMonthEnd);
    const monthSalary = sum(transactionsInRange('income', monthStart, currentEnd).filter(tx => tx.category === 'salary').map(tx => tx.amount));
    const previousMonthSalary = sum(transactionsInRange('income', previousMonthStart, previousMonthEnd).filter(tx => tx.category === 'salary').map(tx => tx.amount));
    const todayExpense = sumTransactions('expense', startOfDay(now), todayEnd);
    const monthBalance = monthIncome - monthExpense;
    const savingsRate = monthIncome > 0 ? Math.round(monthBalance / monthIncome * 100) : 0;
    const optionalExpense = sum(transactionsInRange('expense', monthStart, currentEnd).filter(tx => tx.necessity === 'optional').map(tx => tx.amount));

    const categories = new Map();
    transactionsInRange('expense', monthStart, currentEnd).forEach(tx => categories.set(tx.category, (categories.get(tx.category) || 0) + Number(tx.amount || 0)));
    const categoryRows = [...categories.entries()].map(([key, amount]) => ({ key, label: categoryLabel(key), amount })).sort((a, b) => b.amount - a.amount);

    const daysInMonth = endOfMonth(monthStart).getDate();
    const daysElapsed = isCurrentMonth ? now.getDate() : daysInMonth;
    const projectedExpense = isCurrentMonth && daysElapsed > 0 ? Math.round(monthExpense / daysElapsed * daysInMonth) : monthExpense;
    const expenseLimit = expenseLimitForMonth(selectedKey);
    const remainingLimit = expenseLimit - monthExpense;

    return {
      assets, investment, liquid, cushion, debt, expected, capital, upcomingPayments, freeBalance,
      weekExpense, previousWeekExpense,
      monthExpense, previousMonthExpense,
      monthIncome, previousMonthIncome,
      monthSalary, previousMonthSalary,
      todayExpense, monthBalance, savingsRate, optionalExpense, categoryRows, projectedExpense, remainingLimit,
      weekStart, weekEnd: todayEnd, monthStart, monthEnd: currentEnd, selectedMonth: selectedKey, isCurrentMonth, expenseLimit
    };
  }

  function percentageChange(current, previous) {
    if (!previous) return current ? null : 0;
    return Math.round((current - previous) / previous * 100);
  }

  function compareBadge(current, previous, lowerIsBetter = false) {
    const change = percentageChange(current, previous);
    if (change === null) return '<span class="compare neutral">нет базы</span>';
    if (change === 0) return '<span class="compare neutral">без изменений</span>';
    const good = lowerIsBetter ? change < 0 : change > 0;
    const arrow = change > 0 ? '↑' : '↓';
    return `<span class="compare ${good ? 'good' : 'bad'}">${arrow} ${Math.abs(change)}%</span>`;
  }

  function getFinanceInsights(analytics) {
    const insights = [];
    if (!state.transactions.length) {
      return [{ cls: 'warning', text: 'Добавляй каждый доход и расход. Без фактических операций приложение не сможет показать реальную динамику.' }];
    }

    const weekChange = analytics.isCurrentMonth ? percentageChange(analytics.weekExpense, analytics.previousWeekExpense) : null;
    if (weekChange !== null) {
      if (weekChange > 15) insights.push({ cls: 'danger', text: `Расходы этой недели выросли на ${weekChange}% к прошлой. Проверь ежедневные траты, пока рост не стал новой нормой.` });
      if (weekChange < -10) insights.push({ cls: '', text: `Расходы этой недели снизились на ${Math.abs(weekChange)}%. Зафиксируй, от каких трат отказался, чтобы сохранить результат.` });
    }

    const top = analytics.categoryRows[0];
    if (top && analytics.monthExpense > 0) {
      const share = Math.round(top.amount / analytics.monthExpense * 100);
      if (CATEGORY_REDUCIBLE.has(top.key)) {
        insights.push({ cls: 'warning', text: `Главная зона сокращения - «${top.label}»: ${money(top.amount)}, или ${share}% расходов месяца. Поставь лимит на остаток месяца.` });
      } else {
        insights.push({ cls: '', text: `Больше всего в этом месяце ушло на «${top.label}» - ${money(top.amount)} (${share}%). Проверь, соответствует ли это твоим приоритетам.` });
      }
    }

    if (analytics.expenseLimit > 0 && analytics.projectedExpense > analytics.expenseLimit) {
      insights.push({ cls: 'danger', text: `При текущем темпе расходы месяца могут составить ${money(analytics.projectedExpense)}. Это выше лимита на ${money(analytics.projectedExpense - analytics.expenseLimit)}.` });
    } else if (analytics.expenseLimit > 0 && analytics.monthExpense > 0) {
      insights.push({ cls: '', text: `Прогноз расходов к концу месяца - ${money(analytics.projectedExpense)} при лимите ${money(analytics.expenseLimit)}.` });
    }

    if (analytics.monthExpense > 0 && analytics.optionalExpense > 0) {
      const optionalShare = Math.round(analytics.optionalExpense / analytics.monthExpense * 100);
      if (optionalShare >= 25) insights.push({ cls: 'warning', text: `Необязательные траты составляют ${money(analytics.optionalExpense)} - ${optionalShare}% расходов месяца. Это первая зона для сокращения без ущерба обязательствам.` });
    }

    if (analytics.monthIncome > 0 && analytics.savingsRate < 20) {
      insights.push({ cls: 'warning', text: `Сохраняется только ${analytics.savingsRate}% дохода. Для роста капитала цель - удерживать минимум 20-30%, не повышая постоянные расходы.` });
    }

    if (analytics.monthSalary || analytics.previousMonthSalary) {
      const salaryChange = percentageChange(analytics.monthSalary, analytics.previousMonthSalary);
      if (salaryChange !== null && salaryChange !== 0) {
        insights.push({ cls: salaryChange > 0 ? '' : 'warning', text: `Зарплата изменилась на ${salaryChange > 0 ? '+' : ''}${salaryChange}% к прошлому месяцу: сейчас ${money(analytics.monthSalary)}.` });
      }
    }

    return insights.slice(0, 4);
  }

  function customExpenseCategoryById(id) {
    return (state.customExpenseCategories || []).find(category => category.id === id) || null;
  }

  function expenseCategoryList() {
    return [...EXPENSE_CATEGORIES, ...(state.customExpenseCategories || []).map(category => [category.id, category.name])];
  }

  function categoryLabel(key) {
    return ALL_CATEGORIES.get(key) || customExpenseCategoryById(key)?.name || 'Другое';
  }

  function normalizeExpenseText(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[«»“”„]/g, ' ')
      .replace(/[^a-zа-я0-9+.,₽\s-]/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function accountTypeText(type) {
    return ({ card: 'Карта', cash: 'Наличные', savings: 'Накопительный счёт', investment: 'Инвестиции' })[type] || 'Счёт';
  }

  function obligationTypeText(type) {
    return ({ expected: 'Ожидаемый доход', debt: 'Долг', payment: 'Обязательный платёж' })[type] || 'Обязательство';
  }

  function taskStatusText(status) {
    return ({ todo: 'К выполнению', doing: 'В работе', waiting: 'Жду', deferred: 'Отложено', done: 'Выполнено' })[status] || 'К выполнению';
  }

  function projectStatusText(status) {
    return ({ active: 'Активен', growth: 'Развитие', paused: 'Пауза', completed: 'Завершён' })[status] || 'Активен';
  }

  function paymentStatusText(status) {
    return ({ not_due: 'Не наступила', waiting: 'Ожидается', paid: 'Оплачено', overdue: 'Просрочено' })[status] || 'Не указано';
  }

  function priorityText(priority) {
    return ({ high: 'Высокий', medium: 'Средний', low: 'Низкий' })[priority] || 'Средний';
  }

  function repeatText(repeat) {
    return ({ none: 'Не повторяется', daily: 'Каждый день', weekly: 'Каждую неделю', monthly: 'Каждый месяц' })[repeat] || 'Не повторяется';
  }

  function endOfToday(date = new Date()) {
    const result = new Date(date);
    result.setHours(23, 59, 59, 999);
    return result;
  }

  function monthKey(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  }

  function monthRange(key) {
    const [year, month] = String(key).split('-').map(Number);
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 0, 23, 59, 59, 999);
    return { start, end };
  }

  function monthName(key) {
    const { start } = monthRange(key);
    return new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' }).format(start);
  }

  function monthsForSelect() {
    const keys = new Set();
    const now = new Date();
    for (let index = 0; index < 18; index += 1) keys.add(monthKey(new Date(now.getFullYear(), now.getMonth() - index, 1)));
    state.transactions.forEach(tx => { if (tx.date) keys.add(String(tx.date).slice(0, 7)); });
    return [...keys].sort().reverse();
  }

  function monthMetrics(key) {
    const { start, end: monthEnd } = monthRange(key);
    const now = new Date();
    const end = key === monthKey(now) ? endOfToday(now) : monthEnd;
    const incomeRows = transactionsInRange('income', start, end);
    const expenseRows = transactionsInRange('expense', start, end);
    const income = sum(incomeRows.map(tx => tx.amount));
    const expense = sum(expenseRows.map(tx => tx.amount));
    const salary = sum(incomeRows.filter(tx => tx.category === 'salary').map(tx => tx.amount));
    const net = income - expense;
    const savingsRate = income > 0 ? Math.round(net / income * 100) : 0;
    const categories = new Map();
    expenseRows.forEach(tx => categories.set(tx.category, (categories.get(tx.category) || 0) + Number(tx.amount || 0)));
    const optionalExpense = sum(expenseRows.filter(tx => tx.necessity === 'optional').map(tx => tx.amount));
    const workExpense = sum(expenseRows.filter(tx => tx.scope === 'work').map(tx => tx.amount));
    return { key, income, expense, salary, net, savingsRate, categories, optionalExpense, workExpense };
  }

  function compareSentence(label, current, base, lowerIsBetter = false, unit = '₽') {
    const change = percentageChange(current, base);
    if (change === null) {
      const cls = current > 0 && lowerIsBetter ? 'bad' : 'neutral';
      return `<span class="compare ${cls}">нет базы для сравнения</span>`;
    }
    if (change === 0) return '<span class="compare neutral">без изменений</span>';
    const rose = change > 0;
    const good = lowerIsBetter ? !rose : rose;
    const feminine = new Set(['Зарплата', 'Дисциплина']);
    const neuter = new Set(['Выполнение']);
    const plural = new Set(['Доходы', 'Расходы', 'Сбережения']);
    const verb = feminine.has(label) ? (rose ? 'выросла' : 'снизилась') : neuter.has(label) ? (rose ? 'выросло' : 'снизилось') : plural.has(label) ? (rose ? 'выросли' : 'снизились') : (rose ? 'вырос' : 'снизился');
    return `<span class="compare ${good ? 'good' : 'bad'}">${label} ${verb} на ${Math.abs(change)}%</span>`;
  }

  function taskWeekStats(date = new Date(), partial = false) {
    const start = startOfWeek(date);
    const end = partial ? endOfToday(date) : endOfWeek(date);
    const rows = state.tasks.filter(task => task.due && dateInRange(task.due, start, end));
    const completed = rows.filter(task => task.status === 'done').length;
    return { total: rows.length, completed, rate: rows.length ? Math.round(completed / rows.length * 100) : 100 };
  }

  function habitWeekStats(date = new Date(), currentPartial = false) {
    const start = startOfWeek(date);
    const maxDays = currentPartial ? ((date.getDay() || 7)) : 7;
    let planned = 0;
    let completed = 0;
    state.habits.forEach(habit => {
      for (let offset = 0; offset < maxDays; offset += 1) {
        const day = addDays(start, offset);
        if ((habit.schedule || []).includes(day.getDay())) {
          planned += 1;
          if (habit.logs?.[localISO(day)]) completed += 1;
        }
      }
    });
    return { planned, completed, rate: planned ? Math.round(completed / planned * 100) : 100 };
  }

  function recordSnapshot() {
    state.snapshots ||= [];
    const analytics = getFinanceAnalytics();
    const tasks = taskWeekStats(new Date(), true);
    const habits = habitWeekStats(new Date(), true);
    const snapshot = {
      date: todayISO(),
      capital: analytics.capital,
      assets: analytics.assets,
      liquid: analytics.liquid,
      debt: analytics.debt,
      monthIncome: analytics.monthIncome,
      monthExpense: analytics.monthExpense,
      savingsRate: analytics.savingsRate,
      taskRate: tasks.rate,
      habitRate: habits.rate,
      activeProjects: state.projects.filter(project => ['active', 'growth'].includes(project.status)).length,
      overdueTasks: state.tasks.filter(task => task.status !== 'done' && task.due && task.due < todayISO()).length,
      updatedAt: new Date().toISOString()
    };
    const existing = state.snapshots.find(item => item.date === snapshot.date);
    if (existing) Object.assign(existing, snapshot); else state.snapshots.push(snapshot);
    state.snapshots = state.snapshots.slice().sort((a, b) => a.date.localeCompare(b.date)).slice(-730);
  }

  function snapshotChange(key) {
    const rows = (state.snapshots || []).slice().sort((a, b) => a.date.localeCompare(b.date));
    if (rows.length < 2) return null;
    const current = Number(rows.at(-1)?.[key] || 0);
    const previous = Number(rows.at(-2)?.[key] || 0);
    return { current, previous, change: current - previous, percent: percentageChange(current, previous) };
  }

  function lineChart(rows, key, label = '') {
    if (rows.length < 2) return '<div class="item-meta">Динамика капитала появится после двух дней использования новой версии.</div>';
    const width = 640;
    const height = 170;
    const values = rows.map(row => Number(row[key] || 0));
    const min = Math.min(...values);
    const max = Math.max(...values);
    const spread = Math.max(1, max - min);
    const points = rows.map((row, index) => {
      const x = rows.length === 1 ? width / 2 : (index / (rows.length - 1)) * width;
      const y = height - 18 - ((Number(row[key] || 0) - min) / spread) * (height - 38);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return `<div class="line-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(label)}"><line x1="0" y1="${height - 18}" x2="${width}" y2="${height - 18}" class="chart-axis"/><polyline points="${points}" class="chart-line"/></svg><div class="chart-labels"><span>${dateText(rows[0].date)}</span><span>${dateText(rows.at(-1).date)}</span></div></div>`;
  }

  function dualBarChart(rows) {
    const max = Math.max(1, ...rows.flatMap(row => [row.income, row.expense]));
    return `<div class="dual-chart">${rows.map(row => `<div class="dual-column"><div class="dual-bars"><span class="income-bar" style="height:${Math.max(3, Math.round(row.income / max * 100))}%"></span><span class="expense-bar" style="height:${Math.max(3, Math.round(row.expense / max * 100))}%"></span></div><small>${escapeHtml(row.label)}</small></div>`).join('')}</div><div class="chart-legend"><span><i class="legend-income"></i>Доход</span><span><i class="legend-expense"></i>Расход</span></div>`;
  }

  function monthlyMoneySeries(count = 6) {
    const now = new Date();
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - (count - 1 - index), 1);
      const metrics = monthMetrics(monthKey(date));
      return { label: monthLabel(date), income: metrics.income, expense: metrics.expense, net: metrics.net };
    });
  }

  function estimatedCapitalSeries(count = 6) {
    const analytics = getFinanceAnalytics();
    const now = new Date();
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - (count - 1 - index), 1);
      const end = endOfMonth(date);
      const futureDelta = sum(state.transactions.filter(tx => {
        const txDate = parseISO(tx.date);
        return txDate && txDate > end && txDate <= endOfToday(now);
      }).map(tx => Number(tx.amount || 0) * (tx.type === 'income' ? 1 : -1)));
      return { label: monthLabel(date), capital: analytics.capital - futureDelta };
    });
  }

  function heroSparkline(rows, key = 'capital') {
    const values = rows.map(row => Number(row[key] || 0));
    if (values.length < 2) return '<div class="hero-spark-empty">Динамика появится после операций</div>';
    const width = 640;
    const height = 110;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const spread = Math.max(1, max - min);
    const points = values.map((value, index) => {
      const x = (index / Math.max(1, values.length - 1)) * width;
      const y = height - 10 - ((value - min) / spread) * (height - 22);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const area = `0,${height} ${points} ${width},${height}`;
    return `<div class="hero-sparkline"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="heroArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".26"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><polygon points="${area}" fill="url(#heroArea)"/><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;
  }

  function compactMoneyChart(rows, key = 'capital') {
    const max = Math.max(1, ...rows.map(row => Math.abs(Number(row[key] || 0))));
    return `<div class="money-chart">${rows.map(row => `<div class="money-column"><div class="money-bar-track"><span style="height:${Math.max(4, Math.round(Math.abs(Number(row[key] || 0)) / max * 100))}%"></span></div><small>${escapeHtml(row.label)}</small></div>`).join('')}</div>`;
  }

  function goalPace(goal, current, percent) {
    if (!goal.deadline) return { cls: 'neutral', text: 'Без срока' };
    const start = new Date(goal.createdAt || new Date(new Date().getFullYear(), 0, 1));
    const end = parseISO(goal.deadline);
    const now = new Date();
    if (!end || end <= start) return { cls: 'neutral', text: 'Проверь срок цели' };
    const expected = Math.max(0, Math.min(100, Math.round((now - start) / (end - start) * 100)));
    const gap = percent - expected;
    if (gap >= -5) return { cls: 'good', text: gap >= 5 ? `Опережение ${gap} п.п.` : 'Идёшь по плану' };
    return { cls: 'bad', text: `Отставание ${Math.abs(gap)} п.п.` };
  }

  function systemInsights() {
    const analytics = getFinanceAnalytics();
    const currentTasks = taskWeekStats(new Date(), true);
    const previousTasks = taskWeekStats(addDays(new Date(), -7), true);
    const currentHabits = habitWeekStats(new Date(), true);
    const previousHabits = habitWeekStats(addDays(new Date(), -7), true);
    const rows = [...getFinanceInsights(analytics)];
    if (currentTasks.rate < previousTasks.rate - 10) rows.push({ cls: 'danger', text: `Выполнение задач снизилось с ${previousTasks.rate}% до ${currentTasks.rate}%. Уменьши число активных задач и закрой 3 ключевые.` });
    if (currentHabits.rate < previousHabits.rate - 10) rows.push({ cls: 'warning', text: `Дисциплина просела на ${previousHabits.rate - currentHabits.rate} п.п. Самая сильная коррекция - вернуть 1-2 базовые привычки, а не пытаться закрыть все сразу.` });
    const overdueProjects = state.projects.filter(project => project.paymentStatus === 'overdue' || (project.paymentStatus === 'waiting' && project.paymentDate && project.paymentDate < todayISO()));
    if (overdueProjects.length) rows.push({ cls: 'danger', text: `${overdueProjects.length} проект(а) с просроченной оплатой. Это прямой риск денежного потока - поставь контакт с клиентом в задачи сегодня.` });
    const stalled = state.projects.filter(project => ['active', 'growth'].includes(project.status) && !String(project.next || '').trim());
    if (stalled.length) rows.push({ cls: 'warning', text: `${stalled.length} активных проект(а) без следующего шага. Проект без следующего действия фактически стоит.` });
    const laggingGoals = state.goals.filter(goal => {
      const current = goalCurrent(goal);
      const percent = Math.max(0, Math.min(100, Math.round(current / Math.max(1, Number(goal.target || 1)) * 100)));
      return goalPace(goal, current, percent).cls === 'bad';
    });
    if (laggingGoals.length) rows.push({ cls: 'warning', text: `${laggingGoals.length} цель(и) отстают от плана. У каждой должен быть конкретный следующий шаг на текущую неделю.` });
    if (!state.transactions.length) rows.push({ cls: 'warning', text: 'Прогресс денег не считается без операций. Добавляй доходы и расходы сразу после факта.' });
    return rows.slice(0, 8);
  }

  function render() {
    recalculateAccountBalances();
    applyTheme();
    $('#todayLabel').textContent = new Intl.DateTimeFormat('ru-RU', {weekday:'short', day:'numeric',month:'long'}).format(new Date());
    document.body.dataset.screen = currentScreen;
    const titles = { dashboard: 'Главная', tasks: 'План', finance: 'Финансы', life: 'Life Map', projects: 'Проекты', growth: 'Цели', assistant: 'Alexander AI' };
    $('#screenTitle').textContent = titles[currentScreen] || 'Главная';
    // Защита от старой закэшированной разметки V12, где Life был добавлен в меню дважды.
    $$('.bottom-nav .nav-item[data-screen="life"]').forEach(button => button.remove());
    const activeNavScreen = currentScreen === 'life' ? lifeReturnScreen : currentScreen === 'projects' ? 'tasks' : currentScreen;
    $$('.nav-item').forEach(button => {
      const active = button.dataset.screen === activeNavScreen;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    const renderer = { dashboard: renderRedesignHome, tasks: renderTasks, finance: renderRedesignFinance, life: renderLifeMap, projects: renderProjects, growth: renderRedesignGoals, assistant: renderRedesignAssistant }[currentScreen] || renderRedesignHome;
    setFloatingAddVisible(false);
    renderer();
    requestAnimationFrame(() => { recalculateFloatingAddThresholds(); updateFloatingAddVisibility(); });
  }

  function taskCompletionToday() {
    const tasks = state.tasks.filter(task => task.due === todayISO());
    if (!tasks.length) return 100;
    return Math.round(tasks.filter(task => task.status === 'done').length / tasks.length * 100);
  }

  function habitCompletionToday() {
    const scheduled = state.habits.filter(habit => (habit.schedule || []).includes(new Date().getDay()));
    if (!scheduled.length) return 100;
    return Math.round(scheduled.filter(habit => habit.logs?.[todayISO()]).length / scheduled.length * 100);
  }

  function overallScore() {
    const finance = getFinanceAnalytics();
    const taskScore = taskCompletionToday();
    const habitScore = habitCompletionToday();
    const cushionScore = Math.max(0, Math.min(100, Math.round(finance.cushion / Math.max(1, state.profile.cushionTarget) * 100)));
    return Math.round(taskScore * 0.4 + habitScore * 0.25 + cushionScore * 0.35);
  }

  function getMainTask() {
    const priorities = { high: 0, medium: 1, low: 2 };
    return state.tasks
      .filter(task => task.status !== 'done' && (!task.due || task.due <= todayISO()))
      .sort((a, b) => (priorities[a.priority] ?? 1) - (priorities[b.priority] ?? 1) || (a.due || '9999').localeCompare(b.due || '9999'))[0];
  }

  function getIncomeTargetForMonth(monthValue = monthKey(new Date())) {
    const monthlyTargets = state.profile.monthlyIncomeTargets || {};
    const selected = Number(monthlyTargets[monthValue]);
    return Number.isFinite(selected) && selected > 0 ? selected : Number(state.profile.monthlyIncomeTarget || 0);
  }

  const interfaceIcons = {
    plus: 'M12 5v14M5 12h14',
    minus: 'M5 12h14',
    transfer: 'M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4',
    check: 'M20 11v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9M8 11l4 4L21 6',
    wallet: 'M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a3 3 0 0 1-3-3V7m18 7h-5a1 1 0 0 0 0 3h5',
    shield: 'M12 22s7-3.5 7-9V6l-7-3-7 3v7c0 5.5 7 9 7 9Zm-3-10 2 2 4-4',
    layers: 'm12 3 9 5-9 5-9-5 9-5Zm9 9-9 5-9-5m18 4-9 5-9-5',
    chart: 'M5 20v-6m7 6V4m7 16V9',
    calendar: 'M7 3v4m10-4v4M4 10h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
    target: 'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 8-8m-1 0h2v2',
    spark: 'M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10Z',
    arrow: 'm9 18 6-6-6-6',
    back: 'm15 18-6-6 6-6',
    note: 'M14 3H6v18h12V7l-4-4Zm0 0v5h4M9 12h6m-6 4h6',
    health: 'M20 5a5 5 0 0 0-8 2 5 5 0 0 0-8-2c-4 4-1 9 8 15 9-6 12-11 8-15ZM5 12h4l2-3 2 6 2-3h4',
    bag: 'M5 8h14l1 12H4L5 8Zm4 2V6a3 3 0 1 1 6 0v4',
    external: 'M13 4h7v7m0-7-9 9m7 0v7H4V6h7',
    history: 'M3 12a9 9 0 1 1 2.8 6.5M3 5v7h7m2-5v5l3 2',
    card: 'M3 6h18v12H3zM3 10h18M6 15h4',
    warning: 'M12 3 2 21h20L12 3Zm0 6v5m0 3h.01',
    trend: 'm3 17 6-6 4 4 7-8m-6 0h6v6',
    gift: 'M3 8h18v4H3zm2 4v8h14v-8M12 8v12m0-12H8a2.5 2.5 0 1 1 2.1-3.9L12 8Zm0 0h4a2.5 2.5 0 1 0-2.1-3.9L12 8Z'
  };
  const uiIcon = name => `<svg class="ios-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${interfaceIcons[name]}"/></svg>`;
  const headingIcon = (icon, label) => `${uiIcon(icon)}<span>${label}</span>`;

  const dashboardMoney = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const dashboardSignedMoney = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  let dashboardBalancesHidden = false;

  function dashboardOverview(analytics) {
    const now = new Date();
    const todayIncome = sumTransactions('income', startOfDay(now), endOfToday(now));
    const balanceText = value => dashboardBalancesHidden ? '••••' : dashboardMoney.format(value) + ' ₽';
    const signedMoney = value => dashboardBalancesHidden ? '••••' : dashboardSignedMoney.format(value) + ' ₽';
    const target = Number(state.profile.cushionTarget);
    const progress = target > 0 ? Math.max(0, Math.min(100, Math.round(analytics.cushion / target * 100))) : 0;
    const accounts = getCushionAccounts();
    const breakdown = accounts.map(account => escapeHtml(account.name) + ' ' + balanceText(account.balance)).join(' · ');
    const visibilityLabel = dashboardBalancesHidden ? 'Показать суммы на Главной' : 'Скрыть суммы на Главной';

    return `
      <section class="home-overview-card home-balances" aria-label="Балансы">
        <div class="home-overview-row">
          <div><small class="ios-heading-icon">${headingIcon('wallet', 'Основной баланс')}</small><strong class="home-main-amount">${balanceText(getDefaultAccount().balance)}</strong></div>
          <button type="button" id="homeBalanceVisibility" class="home-overview-icon" aria-label="${visibilityLabel}" aria-pressed="${dashboardBalancesHidden}"><img src="assets/home/imgIconEye.svg" width="22" height="22" alt=""></button>
        </div>
        <div class="home-overview-metrics home-overview-divider">
          <div><small class="ios-heading-icon">${headingIcon('layers', 'Всего на счетах')}</small><strong>${balanceText(analytics.assets)}</strong></div>
          <div><small class="ios-heading-icon">${headingIcon('shield', 'Подушка')}</small><strong class="home-positive">${balanceText(analytics.cushion)}</strong></div>
        </div>
        ${breakdown && !dashboardBalancesHidden ? `<p class="home-reserve-accounts">${breakdown}</p>` : ''}
        ${target > 0 && !dashboardBalancesHidden ? `<div class="home-reserve-target">
          <div class="home-overview-row"><small>Ориентир подушки</small><small class="home-positive">${dashboardMoney.format(target)} ₽ · ${progress}%</small></div>
          <progress aria-label="Прогресс подушки" value="${progress}" max="100"></progress>
        </div>` : ''}
      </section>
      <div class="home-quick-actions" role="group" aria-label="Быстрые операции">
        <button type="button" id="homeQuickIncome">${uiIcon('plus')}Доход</button>
        <button type="button" id="homeQuickExpense">${uiIcon('minus')}Расход</button>
        <button type="button" id="homeQuickTransfer">${uiIcon('transfer')}Перевод</button>
        <button type="button" id="homeQuickTask">${uiIcon('check')}Задача</button>
      </div>
      <section class="home-overview-card home-today" aria-labelledby="homeTodayTitle">
        <h2 id="homeTodayTitle" class="ios-heading-icon">${headingIcon('chart', 'Сегодня')}</h2>
        <div class="home-overview-metrics">
          <div><small>Доходы</small><strong class="home-positive">${signedMoney(todayIncome)}</strong></div>
          <div><small>Расходы</small><strong class="home-negative">${signedMoney(-analytics.todayExpense)}</strong></div>
        </div>
        <div class="home-overview-row home-overview-divider"><small>Разница за день</small>
          <strong class="${todayIncome >= analytics.todayExpense ? 'home-positive' : 'home-negative'}">${signedMoney(todayIncome - analytics.todayExpense)}</strong>
        </div>
      </section>`;
  }

  function renderDashboard() {
    const analytics = getFinanceAnalytics();
    const today = todayISO();
    const mainTasks = state.tasks
      .filter(task => task.status !== 'done' && task.status !== 'deferred' && task.due)
      .sort((a, b) => Number(a.due > today) - Number(b.due > today) || ({ high: 0, medium: 1, low: 2 }[a.priority] ?? 1) - ({ high: 0, medium: 1, low: 2 }[b.priority] ?? 1) || (a.due || '9999').localeCompare(b.due || '9999'))
      .slice(0, 3);
    app.innerHTML = `
      ${dashboardOverview(analytics)}

      <section class="home-overview-card" aria-labelledby="homeUpcomingTitle">
        <div class="home-overview-row"><h2 id="homeUpcomingTitle">Ближайшие действия</h2><button class="link-btn home-plan-link" type="button" data-go="tasks">План <span aria-hidden="true">›</span></button></div>
        ${mainTasks.length ? `<div class="list compact-list">${mainTasks.map(task => taskItem(task, { relativeDue: true })).join('')}</div>` : '<p class="home-empty">Нет ближайших задач</p>'}
      </section>

      <button class="ios-shortcut ios-highlight" type="button" data-go="assistant">
        ${uiIcon('spark')}<span><b>Alexander AI</b><small>Сводка, источники данных и GPT</small></span>${uiIcon('arrow')}
      </button>

      ${dashboardBalancesHidden ? '<p class="home-empty">Суммы на Главной скрыты.</p>' : ''}
    `;
    $('#homeBalanceVisibility').addEventListener('click', () => {
      dashboardBalancesHidden = !dashboardBalancesHidden;
      renderDashboard();
      $('#homeBalanceVisibility').focus();
    });
    $('#homeQuickIncome').addEventListener('click', () => openHomeOperation('income'));
    $('#homeQuickExpense').addEventListener('click', () => openHomeOperation('expense'));
    $('#homeQuickTask').addEventListener('click', () => openTaskModal());
    $('#homeQuickTransfer').addEventListener('click', () => openHomeOperation('transfer'));
    bindCommon();
  }

  function taskItem(task, { relativeDue = false } = {}) {
    const project = state.projects.find(item => item.id === task.projectId);
    const projectName = project?.name || task.project || 'Без проекта';
    const overdue = task.status !== 'done' && task.due && task.due < todayISO();
    return `
      <div class="item ${task.status === 'done' ? 'done' : ''} ${overdue ? 'overdue' : ''} ${currentScreen === 'tasks' && task.isMainForDay ? 'task-weekly-primary-item' : ''}">
        <input class="check task-check" type="checkbox" data-id="${task.id}" ${task.status === 'done' ? 'checked' : ''}>
        <div class="item-main">
          <div class="item-title">${escapeHtml(task.title)}${currentScreen === 'tasks' && task.isMainForDay && task.status !== 'done' ? ' <span class="task-weekly-main-mark">★ Главная</span>' : ''}</div>
          <div class="item-meta">${escapeHtml(projectName)} · ${relativeDue && task.due < todayISO() ? 'Просрочено · ' : relativeDue && task.due === todayISO() ? 'Сегодня · ' : ''}${dateText(task.due)}${task.dueTime ? `, ${escapeHtml(task.dueTime)}` : ''}</div>
          <div class="pill-row">
            <span class="badge ${task.priority}">${priorityText(task.priority)}</span>
            <span class="badge status-${task.status}">${taskStatusText(task.status)}</span>
            ${task.repeat !== 'none' ? `<span class="badge">↻ ${repeatText(task.repeat)}</span>` : ''}
          </div>
          ${currentScreen === 'tasks' && task.weeklyGoalId && state.weeklyTaskGoals.some(goal => goal.id === task.weeklyGoalId) ? `<div class="task-weekly-related">Цель недели: ${escapeHtml(state.weeklyTaskGoals.find(goal => goal.id === task.weeklyGoalId).title)}</div>` : ''}
          ${currentScreen === 'tasks' && task.postponements?.length ? `<div class="task-weekly-related">Переносов: ${task.postponements.length}; причина: ${escapeHtml(task.postponements.at(-1).reason)}</div>` : ''}
          ${currentScreen === 'tasks' && task.status !== 'done' && task.due ? `<div class="task-weekly-inline-actions"><button type="button" class="task-weekly-smallbtn make-task-main" data-id="${task.id}" ${task.isMainForDay ? 'disabled' : ''}>${task.isMainForDay ? 'Главная дня' : 'Сделать главной'}</button><button class="task-weekly-smallbtn postpone-task" type="button" data-id="${task.id}">Перенести</button></div>` : ''}
        </div>
        <div class="item-actions">
          <button class="mini-btn edit-task" type="button" data-id="${task.id}" aria-label="Редактировать">✎</button>
          <button class="mini-btn delete-task" type="button" data-id="${task.id}" aria-label="Удалить">×</button>
        </div>
      </div>`;
  }

  function lifeMapLauncherMarkup() {
    const active = state.lifeMap.filter(item => item.status !== 'done' && item.type !== 'done').length;
    const completed = state.lifeMap.filter(item => item.status === 'done' || item.type === 'done').length;
    return `<button class="ios-shortcut" id="openLifeMapFromTasks" type="button">
      ${uiIcon('layers')}<span><b>Карта жизни</b><small>${active} активных · ${completed} выполнено</small></span>${uiIcon('arrow')}
    </button>`;
  }

  function bindLifeMapLauncher() {
    $('#openLifeMapFromTasks')?.addEventListener('click', () => switchScreen('life'));
  }

  // Недельные цели относятся только к задачам, не к финансовым целям из state.goals.
  const TASK_DELAY_REASONS = [
    'Не хватило времени', 'Слишком большая задача', 'Неясен следующий шаг',
    'Ждал другого человека', 'Изменились приоритеты', 'Другое'
  ];
  const taskWeekKey = date => localISO(startOfWeek(parseISO(date || todayISO())));
  const taskWeekGoals = weekStart => state.weeklyTaskGoals.filter(goal => goal.weekStart === weekStart);
  const taskGoalName = id => state.weeklyTaskGoals.find(goal => goal.id === id)?.title || '';

  function taskWeeklySummaryMarkup() {
    const weekStart = selectedTaskWeekStart;
    const weekEnd = localISO(addDays(parseISO(weekStart), 6));
    const goals = taskWeekGoals(weekStart);
    const weekTasks = state.tasks.filter(task => task.due >= weekStart && task.due <= weekEnd);
    const done = weekTasks.filter(task => task.status === 'done').length;
    const completedGoals = goals.filter(goal => goal.completedAt).length;
    const isCurrent = weekStart === taskWeekKey(todayISO());
    return `<section class="section task-weekly-section" aria-label="Недельные цели">
      <div class="task-weekly-card">
        <div class="task-weekly-header">
          <div><div class="task-weekly-title">Цели на неделю</div>
            <div class="task-weekly-subtitle">${dateText(weekStart)} - ${dateText(weekEnd)}${isCurrent ? ' · текущая неделя' : ''}</div></div>
          <div class="task-weekly-controls">
            <button class="task-weekly-arrow" type="button" id="taskPrevWeek" aria-label="Предыдущая неделя">‹</button>
            <button class="task-weekly-arrow" type="button" id="taskNextWeek" aria-label="Следующая неделя">›</button>
          </div>
        </div>
        <div class="task-weekly-stats"><span>Цели: <strong>${completedGoals}/${goals.length}</strong></span><span>Задачи недели: <strong>${done}/${weekTasks.length}</strong></span></div>
        <div class="task-weekly-list">
          ${goals.length ? goals.map(goal => {
            const related = state.tasks.filter(task => task.weeklyGoalId === goal.id);
            const relatedDone = related.filter(task => task.status === 'done').length;
            return `<div class="task-weekly-goal ${goal.completedAt ? 'completed' : ''}">
              <input class="task-weekly-check task-weekly-complete" aria-label="Цель выполнена: ${escapeHtml(goal.title)}" type="checkbox" data-id="${goal.id}" ${goal.completedAt ? 'checked' : ''}>
              <div class="task-weekly-goal-main"><div class="task-weekly-goal-title">${escapeHtml(goal.title)}</div>
                ${goal.result ? `<div class="task-weekly-goal-info">Результат: ${escapeHtml(goal.result)}</div>` : ''}
                <div class="task-weekly-goal-info">Связанные задачи: ${relatedDone}/${related.length} выполнено</div></div>
              <button class="task-weekly-smallbtn task-weekly-edit" type="button" aria-label="Изменить цель" data-id="${goal.id}">✎</button>
              <button class="task-weekly-smallbtn task-weekly-remove" type="button" aria-label="Удалить цель" data-id="${goal.id}">×</button>
            </div>`;
          }).join('') : '<div class="task-weekly-subtitle">Запиши до 3 результатов, которых хочешь достичь к концу недели.</div>'}
        </div>
        <button class="task-weekly-add" id="addTaskWeekGoal" type="button" ${goals.length >= 3 ? 'disabled' : ''}>
          ${goals.length >= 3 ? 'Лимит: 3 цели на неделю' : '+ Добавить цель недели'}
        </button>
      </div>
    </section>`;
  }

  function taskDayFocusMarkup(date) {
    const tasks = state.tasks.filter(task => task.due === date && task.status !== 'done');
    const primary = tasks.find(task => task.isMainForDay);
    const completed = state.tasks.filter(task => task.due === date && task.status === 'done').length;
    return `<div class="task-day-focus" aria-label="Фокус дня">
      <div class="task-weekly-title">Фокус дня</div>
      <div class="task-weekly-subtitle">${tasks.length}/3 активных задач · ${completed} выполнено${tasks.length > 3 ? ' · сократи список до 3' : ''}</div>
      ${primary ? `<div class="task-focus-meta"><strong>${escapeHtml(primary.title)}</strong><span class="task-focus-badge">ГЛАВНАЯ ЗАДАЧА</span></div>` : `<small>Выбери главную задачу кнопкой «Сделать главной» в её карточке.</small>`}
    </div>`;
  }

  function openTaskWeekGoalModal(item = null) {
    const weekStart = item?.weekStart || selectedTaskWeekStart;
    if (!item && taskWeekGoals(weekStart).length >= 3) { toast('Можно выбрать только 3 цели на неделю'); return; }
    openModal(item ? 'Изменить цель недели' : 'Новая цель недели', `
      <div class="field"><label>Результат недели</label><input name="title" maxlength="130" required placeholder="Например, подготовить сайт к рекламе" value="${escapeHtml(item?.title || '')}"></div>
      <div class="field"><label>Критерий готовности (необязательно)</label><textarea name="result" placeholder="Что должно быть готово к концу недели">${escapeHtml(item?.result || '')}</textarea></div>
      <div class="task-weekly-subtitle">Неделя: ${dateText(weekStart)} - ${dateText(localISO(addDays(parseISO(weekStart), 6)))}</div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      const title = String(data.title || '').trim();
      if (!title) return false;
      if (item) Object.assign(item, { title, result: data.result || '' });
      else state.weeklyTaskGoals.push({ id: uid(), weekStart, title, result: data.result || '', createdAt: new Date().toISOString(), completedAt: null });
      return true;
    });
  }

  function taskWeeklyGoalOptions(due, selectedId = '') {
    const goals = taskWeekGoals(taskWeekKey(due));
    return `<option value="">Без цели недели</option>${goals.map(goal => `<option value="${goal.id}" ${selectedId === goal.id ? 'selected' : ''}>${escapeHtml(goal.title)}</option>`).join('')}`;
  }

  function openPostponeTaskModal(task) {
    if (!task || task.status === 'done') return;
    const earliest = [localISO(addDays(parseISO(task.due || todayISO()), 1)), localISO(addDays(new Date(), 1))].sort().at(-1);
    const suggested = earliest;
    openModal('Перенести задачу', `
      <div class="field"><label>Новая дата</label><input name="due" type="date" min="${earliest}" value="${suggested}" required></div>
      <div class="field"><label>Что помешало выполнить?</label><select name="reason" required><option value="">Выбери причину</option>${TASK_DELAY_REASONS.map(reason => `<option value="${reason}">${reason}</option>`).join('')}</select></div>
      <div class="field"><label>Комментарий (необязательно)</label><textarea name="details" placeholder="Что изменить, чтобы задача была выполнена"></textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      if (data.due <= (task.due || todayISO()) || !data.reason) { alert('Выбери более позднюю дату и причину переноса.'); return false; }
      if (state.tasks.filter(item => item.id !== task.id && item.status !== 'done' && item.due === data.due).length >= 3) { alert('На выбранный день уже есть 3 активные задачи. Выбери другую дату.'); return false; }
      task.postponements ||= [];
      task.postponements.push({ from: task.due || '', to: data.due, reason: data.reason, details: data.details || '', at: new Date().toISOString() });
      task.isMainForDay = false;
      task.due = data.due;
      task.status = 'todo';
      return true;
    });
  }

  function bindTaskWeeklyActions() {
    $('#taskPrevWeek')?.addEventListener('click', () => { selectedTaskWeekStart = localISO(addDays(parseISO(selectedTaskWeekStart), -7)); renderTasks(); });
    $('#taskNextWeek')?.addEventListener('click', () => { selectedTaskWeekStart = localISO(addDays(parseISO(selectedTaskWeekStart), 7)); renderTasks(); });
    $('#addTaskWeekGoal')?.addEventListener('click', () => openTaskWeekGoalModal());
    $$('.task-weekly-edit').forEach(button => button.addEventListener('click', () => openTaskWeekGoalModal(state.weeklyTaskGoals.find(goal => goal.id === button.dataset.id))));
    $$('.task-weekly-remove').forEach(button => button.addEventListener('click', () => {
      const goal = state.weeklyTaskGoals.find(item => item.id === button.dataset.id);
      if (!goal || !confirm(`Удалить цель «${goal.title}»? Связанные задачи сохранятся.`)) return;
      state.weeklyTaskGoals = state.weeklyTaskGoals.filter(item => item.id !== goal.id);
      state.tasks.forEach(task => { if (task.weeklyGoalId === goal.id) task.weeklyGoalId = ''; });
      saveState({ label: 'Удалена цель недели' }); renderTasks();
    }));
    $$('.task-weekly-complete').forEach(input => input.addEventListener('change', () => {
      const goal = state.weeklyTaskGoals.find(item => item.id === input.dataset.id);
      if (!goal) return;
      goal.completedAt = input.checked ? new Date().toISOString() : null;
      saveState({ label: 'Изменён статус цели недели' }); renderTasks();
    }));
    $$('.make-task-main').forEach(button => button.addEventListener('click', () => {
      const task = state.tasks.find(item => item.id === button.dataset.id);
      if (!task || task.status === 'done' || !task.due) return;
      state.tasks.forEach(item => { if (item.due === task.due) item.isMainForDay = item.id === task.id; });
      saveState({ label: 'Выбрана главная задача дня' }); renderTasks();
    }));
    $$('.postpone-task').forEach(button => button.addEventListener('click', () => openPostponeTaskModal(state.tasks.find(item => item.id === button.dataset.id))));
  }

  let planCalendarDate = todayISO();
  let goalView = 'goals';

  function openPlanCalendar() {
    const markup = () => {
      const days = Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(parseISO(planCalendarDate)), index));
      const items = state.tasks.filter(task => task.due === planCalendarDate).sort((a, b) => (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99'));
      return `<div class="ios-panel-heading"><button class="ios-icon-button" type="button" data-calendar-step="-7" aria-label="Предыдущая неделя">${uiIcon('back')}</button><strong>${dateText(localISO(days[0]))} – ${dateText(localISO(days.at(-1)))}</strong><button class="ios-icon-button" type="button" data-calendar-step="7" aria-label="Следующая неделя">${uiIcon('arrow')}</button></div>
        <div class="ios-week">${days.map(day => {
          const key = localISO(day);
          return `<button type="button" data-plan-date="${key}" aria-pressed="${key === planCalendarDate}"><small>${new Intl.DateTimeFormat('ru-RU', {weekday:'short'}).format(day)}</small><strong>${day.getDate()}</strong></button>`;
        }).join('')}</div>
        <ul class="ios-event-list">${items.length ? items.map(task => `<li><span>${escapeHtml(task.dueTime || '')}</span><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(taskStatusText(task.status))}</small></li>`).join('') : '<li>В этот день записей нет.</li>'}</ul>`;
    };
    const refresh = () => {
      modalBody.innerHTML = markup();
      $$('[data-plan-date]', modalBody).forEach(button => button.addEventListener('click', () => { planCalendarDate = button.dataset.planDate; refresh(); $('[aria-pressed="true"]', modalBody)?.focus(); }));
      $$('[data-calendar-step]', modalBody).forEach(button => button.addEventListener('click', () => { planCalendarDate = localISO(addDays(parseISO(planCalendarDate), Number(button.dataset.calendarStep))); refresh(); }));
    };
    openModal('Календарь плана', '', null, { hideActions: true });
    refresh();
  }

  function planOverviewMarkup() {
    const today = todayISO();
    const upcoming = state.tasks.filter(task => task.status !== 'done' && task.due && task.due > today)
      .sort((a, b) => a.due.localeCompare(b.due) || (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99')).slice(0, 3);
    const todayHabits = state.habits.filter(habit => (habit.schedule || []).includes(new Date().getDay()));
    const completed = todayHabits.filter(habit => habit.logs?.[today]).length;
    const modules = [
      ['projects', 'layers', 'Проекты', state.projects.filter(project => ['active', 'growth'].includes(project.status)).length + ' активных'],
      ['habits', 'check', 'Привычки', completed + ' из ' + todayHabits.length + ' сегодня'],
      ['health', 'health', 'Здоровье', 'Тренировки'],
      ['nutrition', 'chart', 'Питание', 'План и параметры'],
      ['growth', 'target', 'Развитие', 'Цели и динамика'],
      ['notes', 'note', 'Заметки', state.notes.length + ' записей']
    ];
    return `<section class="ios-panel">
      <div class="ios-panel-heading"><h2>${headingIcon('calendar', 'Ближайшие события')}</h2><button class="link-btn" id="iosPlanCalendar" type="button">Календарь</button></div>
      <ul class="ios-event-list">${upcoming.length ? upcoming.map(task => `<li><span>${dateText(task.due)}</span><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.dueTime || '')}</small></li>`).join('') : '<li>Ближайших событий нет.</li>'}</ul>
    </section>
    <div class="ios-grid">${modules.map(([id, icon, label, detail]) => `<button class="ios-shortcut" type="button" data-plan-module="${id}">${uiIcon(icon)}<span><b>${label}</b><small>${detail}</small></span></button>`).join('')}</div>`;
  }

  function planWeekStrip() {
    const today = todayISO();
    const start = startOfWeek(new Date());
    return `<section class="ios-panel ios-plan-week"><div class="ios-panel-heading"><h2 class="ios-heading-icon">${headingIcon('calendar', 'Сегодня')}</h2><small>${dateText(today)}</small></div>
      <div class="ios-week">${Array.from({ length: 7 }, (_, index) => {
        const day = addDays(start, index);
        const key = localISO(day);
        return `<button type="button" data-ios-plan-day="${key}" aria-pressed="${key === today}" aria-label="${longDateText(key)}"><small>${new Intl.DateTimeFormat('ru-RU', {weekday:'short'}).format(day)}</small><strong>${day.getDate()}</strong></button>`;
      }).join('')}</div></section>`;
  }

  function renderTasks() {
    const today = todayISO();
    const normalizedSearch = taskFilter === 'plan' ? taskSearch.trim().toLowerCase() : '';
    const baseTasks = state.tasks.filter(task => !normalizedSearch || `${task.title} ${task.project} ${task.notes}`.toLowerCase().includes(normalizedSearch));
    const priorityOrder = { high: 0, medium: 1, low: 2 };
    const sorted = baseTasks.slice().sort((a, b) => (a.status === 'done') - (b.status === 'done') || (a.due || '9999').localeCompare(b.due || '9999') || (priorityOrder[a.priority] ?? 1) - (priorityOrder[b.priority] ?? 1));
    const todayTasks = sorted.filter(task => task.due === today && !['done', 'deferred'].includes(task.status));
    const overdueTasks = sorted.filter(task => task.due && task.due < today && !['done', 'deferred'].includes(task.status));
    const planTasks = sorted.filter(task => task.status !== 'done');
    const completed = sorted.filter(task => task.status === 'done').slice(0, 8);

    const tabBar = `<section class="tabs task-view-tabs">
      ${[['today','Обзор'],['plan','Задачи'],['week','Неделя'],['notes','Заметки']].map(([key,label]) => `<button class="tab ${taskFilter === key ? 'active' : ''}" type="button" data-task-filter="${key}">${label}</button>`).join('')}
      <button class="tab" type="button" data-go="projects">Проекты</button>
    </section>`;

    if (taskFilter === 'notes') {
      app.innerHTML = `${tabBar}${knowledgeSectionMarkup(12)}${lifeMapLauncherMarkup()}`;
      bindCommon();
      bindKnowledgeInline();
      bindLifeMapLauncher();
      $$('[data-task-filter]').forEach(button => button.addEventListener('click', () => { taskFilter = button.dataset.taskFilter; renderTasks(); }));
      return;
    }

    app.innerHTML = `
      ${tabBar}
      ${taskFilter === 'today' ? planWeekStrip() : ''}
      ${taskFilter === 'plan' ? `<section class="task-search-row"><input class="search-input" id="taskSearch" type="search" value="${escapeHtml(taskSearch)}" placeholder="Найти задачу"></section>` : ''}
      ${taskFilter === 'today' ? `
        <section class="ios-panel ios-priorities">
          <div class="section-head"><h2>Сегодня · Приоритеты</h2><span class="badge">${todayTasks.length}</span><button type="button" class="link-btn" id="iosPlanAdd">+ Добавить</button></div>
          <div class="list compact-list">${todayTasks.length ? todayTasks.map(taskItem).join('') : empty('На сегодня задач нет.')}</div>
        </section>
        ${overdueTasks.length ? `<section class="ios-panel"><h2>Просрочено</h2><div class="list compact-list">${overdueTasks.map(taskItem).join('')}</div></section>` : ''}
        ${planOverviewMarkup()}` : taskFilter === 'week' ? `
        <section class="ios-topic-section">${taskWeeklySummaryMarkup()}${taskDayFocusMarkup(today)}</section>` : `
        <section class="section compact-section">
          <div class="section-head"><h2>План</h2><span class="badge">${planTasks.length}</span></div>
          <div class="list compact-list">${planTasks.length ? planTasks.map(taskItem).join('') : empty('Активных задач нет.')}</div>
        </section>
        <section class="section compact-section">
          <div class="section-head"><h2>Выполнено</h2><span class="badge">${completed.length}</span></div>
          <div class="list compact-list">${completed.length ? completed.map(taskItem).join('') : empty('Выполненных задач пока нет.')}</div>
        </section>`}
    `;

    bindCommon();
    bindTaskWeeklyActions();
    $('#iosPlanCalendar')?.addEventListener('click', openPlanCalendar);
    $$('[data-ios-plan-day]').forEach(button => button.addEventListener('click', () => { planCalendarDate = button.dataset.iosPlanDay; openPlanCalendar(); }));
    $('#iosPlanAdd')?.addEventListener('click', () => openTaskModal());
    $$('[data-plan-module]').forEach(button => button.addEventListener('click', () => {
      const module = button.dataset.planModule;
      if (module === 'notes') { taskFilter = 'notes'; renderTasks(); return; }
      if (module === 'projects') { switchScreen('projects'); return; }
      if (module === 'health') { openWorkoutJournal(); return; }
      if (module === 'nutrition') { openModal('Питание', workoutNutritionMarkup(state.workoutProfile), null, { hideActions: true }); return; }
      if (module === 'growth') { goalView = 'progress'; switchScreen('growth'); return; }
      goalView = 'progress';
      switchScreen('growth');
      const habits = document.getElementById('habitDynamics');
      habits?.scrollIntoView({ block: 'start' });
    }));
    $$('[data-task-filter]').forEach(button => button.addEventListener('click', () => { taskFilter = button.dataset.taskFilter; renderTasks(); }));
    bindLifeMapLauncher();
    $('#taskSearch')?.addEventListener('input', event => { taskSearch = event.target.value; renderTasks(); $('#taskSearch')?.focus(); });
  }

  function knowledgeSectionMarkup(limit = 4) {
    const folders = state.noteFolders;
    const notes = state.notes.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, limit);
    return `
      <section class="section">
        <div class="section-head"><h2>База мыслей и идей</h2><div class="action-inline"><button class="link-btn" type="button" id="openKnowledgeInline">Открыть</button><button class="link-btn" type="button" id="addKnowledgeInline">+ Запись</button></div></div>
        <div class="card knowledge-preview-card">
          <div class="folder-chip-row">${folders.map(folder => `<button type="button" class="chip knowledge-folder" data-folder="${folder.id}">${escapeHtml(folder.name)} <small>${state.notes.filter(note => note.folderId === folder.id).length}</small></button>`).join('')}</div>
          <div class="list knowledge-list inline">${notes.length ? notes.map(note => `<div class="card knowledge-note inline-note" data-folder-id="${note.folderId}"><div class="metric-row"><div><div class="item-title">${escapeHtml(note.title)}</div><div class="item-meta">${escapeHtml(folders.find(folder => folder.id === note.folderId)?.name || 'Без папки')} · ${longDateText((note.updatedAt || note.createdAt).slice(0,10))}</div></div><div class="item-actions"><button class="mini-btn edit-note" type="button" data-id="${note.id}">✎</button></div></div><div class="item-note">${escapeHtml(note.body).split('\\n').join('<br>')}</div></div>`).join('') : empty('Записывай идеи, запуски, мысли и выводы прямо здесь.')}</div>
        </div>
      </section>`;
  }

  function bindKnowledgeInline() {
    $('#openKnowledgeInline')?.addEventListener('click', () => renderKnowledgeBase());
    $('#addKnowledgeInline')?.addEventListener('click', () => openKnowledgeNoteModal());
    $$('.knowledge-folder').forEach(button => button.addEventListener('click', () => {
      const folderId = button.dataset.folder;
      $$('.inline-note').forEach(note => note.hidden = note.dataset.folderId !== folderId);
    }));
    $$('.edit-note').forEach(button => button.addEventListener('click', () => openKnowledgeNoteModal(state.notes.find(note => note.id === button.dataset.id))));
  }

  function dailyExpenseSeries(monthKey = financeSelectedMonth) {
    const { start, end } = monthRange(monthKey);
    const days = end.getDate();
    return Array.from({ length: days }, (_, index) => {
      const date = new Date(start.getFullYear(), start.getMonth(), index + 1);
      const iso = localISO(date);
      return { label: String(index + 1), value: sum(state.transactions.filter(tx => tx.type === 'expense' && tx.date === iso).map(tx => tx.amount)) };
    });
  }

  function monthlySalarySeries() {
    return Array.from({ length: 6 }, (_, index) => {
      const date = new Date(new Date().getFullYear(), new Date().getMonth() - (5 - index), 1);
      return { label: monthLabel(date), value: sumTransactions('income', startOfMonth(date), endOfMonth(date), true), salary: sum(transactionsInRange('income', startOfMonth(date), endOfMonth(date)).filter(tx => tx.category === 'salary').map(tx => tx.amount)) };
    }).map(item => ({ label: item.label, value: item.salary }));
  }

  function barChart(series, formatter = money) {
    const maximum = Math.max(1, ...series.map(item => Number(item.value || 0)));
    return `<div class="bar-chart">${series.map(item => {
      const height = item.value ? Math.max(8, Math.round(item.value / maximum * 100)) : 3;
      return `<div class="bar-column" title="${escapeHtml(item.label)}: ${escapeHtml(formatter(item.value))}"><div class="bar-value">${item.value ? escapeHtml(shortMoney(item.value)) : ''}</div><div class="bar-track"><span style="height:${height}%"></span></div><small>${escapeHtml(item.label)}</small></div>`;
    }).join('')}</div>`;
  }

  function shortMoney(value) {
    const number = Number(value || 0);
    if (Math.abs(number) >= 1000000) return `${numberText(number / 1000000)}м`;
    if (Math.abs(number) >= 1000) return `${numberText(number / 1000)}к`;
    return `${Math.round(number)}`;
  }

  let financeOverviewPeriod = 'month';


  let expenseChartPeriod = '7d';
  function expenseChartBins(selectedMonth, period, now = new Date()) {
    const range = monthRange(selectedMonth);
    const anchor = new Date(Math.min(range.end.getTime(), endOfToday(now).getTime()));
    if (anchor < range.start) return [];
    const monthly = period === 'year';
    const from = monthly ? new Date(anchor.getFullYear(), 0, 1)
      : period === 'month' ? range.start
      : startOfDay(addDays(anchor, period === '30d' ? -29 : -6));
    const totals = new Map();
    for (const tx of transactionsInRange('expense', from, anchor)) {
      const key = monthly ? tx.date.slice(0, 7) : tx.date;
      totals.set(key, (totals.get(key) || 0) + Number(tx.amount || 0));
    }
    const bins = [];
    for (let d = from; d <= anchor; d = monthly ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : addDays(d, 1)) {
      const iso = localISO(d);
      bins.push({ label: monthly ? monthLabel(d) + ' ' + d.getFullYear() : dateText(iso), short: monthly ? monthLabel(d) : String(d.getDate()), value: totals.get(monthly ? monthKey(d) : iso) || 0 });
    }
    return bins;
  }

  function expenseTrendModel(bins) {
    const max = Math.max(0, ...bins.map(bin => bin.value));
    const raw = Math.max(1, max / 5);
    const scale = 10 ** Math.floor(Math.log10(raw));
    const step = ([1, 2, 2.5, 5, 10].find(n => n * scale >= raw) || 10) * scale;
    const ceiling = step * Math.max(5, Math.ceil(max / step));
    const count = Math.round(ceiling / step);
    const points = bins.map((bin, i) => ({...bin, x: bins.length === 1 ? 190 : 58 + 263 * i / (bins.length - 1), y: 189 - Math.max(0, bin.value) / ceiling * 145, amount: money(bin.value)}));
    const active = points.reduce((last, point, i) => point.value > 0 ? i : last, Math.max(0, points.length - 1));
    const peak = points.reduce((best,p) => !best || p.value > best.value ? p : best, null);
    const total = sum(bins.map(b => b.value));
    const first = points[0], last = points.at(-1);
    let line = first ? 'M'+first.x+' '+first.y : '';
    for (let i=1;i<points.length;i++) {
      const a=points[i-1], b=points[i], mid=(a.x+b.x)/2;
      line += ' C'+mid+' '+a.y+' '+mid+' '+b.y+' '+b.x+' '+b.y;
    }
    const area = points.length > 1 ? line+' L'+last.x+' 189 L'+first.x+' 189 Z' : '';
    const ticks = Array.from({length:count+1},(_,i)=>({y:189-i*145/count,value:i*step}));
    const labels = points.map((p,i)=>({...p,i})).filter(p=>points.length<=7 || p.i===0 || p.i===points.length-1 || p.i % Math.ceil((points.length-1)/5)===0).filter((p,i,all)=>i===0 || p.i===points.length-1 || all[i+1]?.i===points.length-1 ? (p.i===points.length-1 || all[i+1]?.i!==points.length-1 || points.length<=7 || all[i+1].i-p.i>=Math.ceil((points.length-1)/7)) : true);
    return {points,active,peak,total,average:points.length?total/points.length:0,line,area,ticks,labels};
  }

  function expenseTrendMarkup(selectedMonth) {
    const period = expenseChartPeriod === 'year' && financeOverviewPeriod !== 'year' ? '7d' : expenseChartPeriod;
    const monthly = period === 'year';
    const bins = expenseChartBins(selectedMonth,period);
    const m = expenseTrendModel(bins), point = m.points[m.active];
    const peak = m.peak;
    const options = [['7d','7Д'],['30d','30Д'],['month','Месяц'],...(financeOverviewPeriod==='year'?[['year','Год']]:[])];
    const tooltip = point ? point.label+' - '+point.amount : '';
    const tipWidth = Math.min(250,Math.max(108,tooltip.length*6.4+16));
    const tipX = point ? Math.max(4,Math.min(336-tipWidth,point.x-tipWidth/2)) : 4;
    const tipY = point ? Math.max(3,point.y-34) : 3;
    return `<section class="ios-panel expense-trend aos-expense-design" id="expenseTrend">
      <div class="ios-panel-heading"><h2>${monthly?'Расходы по месяцам':'Расходы по дням'}</h2></div>
      <div class="aos-trend-toolbar"><div class="aos-trend-period" aria-label="Период графика">${options.map(([id,label])=>`<button type="button" data-trend-period="${id}" aria-pressed="${period===id}">${label}</button>`).join('')}</div><strong class="aos-trend-total">${money(m.total)}</strong></div>
      <div class="aos-trend-stats"><div class="aos-trend-peak">${uiIcon('trend')}<div><b>Пик расходов</b><small>${peak&&peak.value>0?escapeHtml(peak.label)+' - '+peak.amount:'Нет расходов'}</small></div></div><div class="aos-trend-average"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19v-5m7 5V9m7 10V4" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" fill="none"/></svg><div><small>${monthly?'Среднее в месяц':'Среднее в день'}</small><b>${money(m.average)}</b></div></div></div>
      ${point?`<div class="aos-trend-range">${escapeHtml(bins[0].label)}${bins.length>1?' - '+escapeHtml(bins.at(-1).label):''}</div>
      <div class="aos-trend-plot"><svg class="expense-trend-chart" viewBox="0 0 340 224" role="img" aria-label="График расходов; для выбора даты используй касание или стрелки">
        <defs><linearGradient id="aosExpenseFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="var(--aos-chart-lime)" stop-opacity=".46"/><stop offset="100%" stop-color="var(--aos-chart-lime)" stop-opacity=".015"/></linearGradient></defs>
        ${m.ticks.map(t=>`<path class="aos-trend-grid" d="M58 ${t.y} H321"/><text class="aos-trend-axis" x="51" y="${t.y+3}" text-anchor="end">${escapeHtml(money(t.value))}</text>`).join('')}
        ${m.area?`<path d="${m.area}" fill="url(#aosExpenseFill)"/>`:''}
        ${m.line&&m.points.length>1?`<path class="aos-trend-curve" d="${m.line}"/>`:''}
        <path class="aos-trend-baseline" d="M58 189 H321"/>
        ${m.labels.map(p=>`<text class="aos-trend-axis aos-trend-x" x="${p.x}" y="214" text-anchor="middle">${escapeHtml(p.i===0||p.i===m.points.length-1?p.label:p.short)}</text>`).join('')}
        <line data-trend-guide class="aos-trend-guide" x1="${point.x}" x2="${point.x}" y1="${point.y}" y2="189"/>
        <circle data-trend-dot class="aos-trend-dot" cx="${point.x}" cy="${point.y}" r="5"/>
        <g data-trend-tooltip transform="translate(${tipX} ${tipY})"><rect class="aos-trend-tip" width="${tipWidth}" height="27" rx="8"/><text class="aos-trend-tip-text" x="${tipWidth/2}" y="17" text-anchor="middle">${escapeHtml(tooltip)}</text></g>
      </svg><input class="aos-trend-access" type="range" min="0" max="${m.points.length-1}" value="${m.active}" aria-label="Выбрать дату расходов" aria-valuetext="${escapeHtml(tooltip)}"></div>
      <div class="aos-trend-selection" aria-live="polite"><span data-trend-date>${escapeHtml(point.label)}</span><strong data-trend-amount>${point.amount}</strong></div>
      `:'<p class="aos-trend-empty">За выбранный период данных пока нет.</p>'}
      <script type="application/json" class="expense-trend-data">${JSON.stringify(m.points)}</script>
    </section>`;
  }

  function bindExpenseTrend() {
    const chart = $('#expenseTrend');
    if (!chart) return;
    chart.querySelectorAll('[data-trend-period]').forEach(button=>button.addEventListener('click',()=>{
      expenseChartPeriod=button.dataset.trendPeriod;
      const replacement=document.createElement('template');
      replacement.innerHTML=expenseTrendMarkup(financeSelectedMonth).trim();
      chart.replaceWith(replacement.content.firstElementChild);
      bindExpenseTrend();
      $('#expenseTrend')?.querySelector('[data-trend-period="'+expenseChartPeriod+'"]')?.focus({preventScroll:true});
    }));
    const slider=chart.querySelector('input'), svg=chart.querySelector('.expense-trend-chart');
    if(!slider||!svg) return;
    const points=JSON.parse(chart.querySelector('.expense-trend-data').textContent);
    const dot=svg.querySelector('[data-trend-dot]'), guide=svg.querySelector('[data-trend-guide]'), tip=svg.querySelector('[data-trend-tooltip]');
    function select(index) {
      const p=points[index]; if(!p) return;
      slider.value=index;
      const label=p.label+' - '+p.amount;
      slider.setAttribute('aria-valuetext',label);
      chart.querySelector('[data-trend-date]').textContent=p.label;
      chart.querySelector('[data-trend-amount]').textContent=p.amount;
      dot.setAttribute('cx',p.x); dot.setAttribute('cy',p.y);
      guide.setAttribute('x1',p.x);guide.setAttribute('x2',p.x);guide.setAttribute('y1',p.y);
      const width=Math.min(250,Math.max(108,label.length*6.4+16));
      tip.setAttribute('transform','translate('+Math.max(4,Math.min(336-width,p.x-width/2))+' '+Math.max(3,p.y-34)+')');
      tip.querySelector('rect').setAttribute('width',width);
      tip.querySelector('text').setAttribute('x',width/2);
      tip.querySelector('text').textContent=label;
    }
    slider.addEventListener('input',()=>select(Number(slider.value)));
    const fromPointer=event=>{
      const matrix=svg.getScreenCTM();if(!matrix)return;
      const {x}=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
      select(Math.max(0,Math.min(points.length-1,Math.round((x-58)/263*(points.length-1)))));
    };
    svg.addEventListener('pointerdown',fromPointer);
    svg.addEventListener('pointermove',event=>{if(event.pointerType==='mouse'&&event.buttons===1)fromPointer(event);});
  }

  function financePeriodOverview(analytics) {
    const now = new Date();
    const { start, end } = monthRange(analytics.selectedMonth);
    const year = Number(analytics.selectedMonth.slice(0, 4));
    const periods = {
      day: [startOfDay(now), endOfToday(now)],
      week: [startOfWeek(now), endOfToday(now)],
      month: [start, analytics.isCurrentMonth ? endOfToday(now) : end],
      year: [new Date(year, 0, 1), year === now.getFullYear() ? endOfToday(now) : new Date(year, 11, 31, 23, 59, 59, 999)]
    };
    const [from, to] = periods[financeOverviewPeriod];
    const expenses = transactionsInRange('expense', from, to);
    const income = sumTransactions('income', from, to);
    const expense = sum(expenses.map(tx => tx.amount));
    const categories = new Map();
    const byDate = new Map();
    const groupByMonth = financeOverviewPeriod === 'year';
    const periodLabel = groupByMonth ? String(year) : financeOverviewPeriod === 'month' ? monthName(analytics.selectedMonth)
      : financeOverviewPeriod === 'week' ? dateText(localISO(from)) + ' – ' + dateText(localISO(to)) : longDateText(localISO(from));
    for (const tx of expenses) {
      const amount = Number(tx.amount) || 0;
      const key = groupByMonth ? tx.date.slice(0, 7) : tx.date;
      categories.set(tx.category, (categories.get(tx.category) || 0) + amount);
      byDate.set(key, (byDate.get(key) || 0) + amount);
    }
    const ranked = [...categories].sort((a, b) => b[1] - a[1]);
    const rows = ranked.slice(0, 5).map(([key, amount]) => [categoryLabel(key), amount]);
    if (ranked.length > 5) rows.push(['Остальное', sum(ranked.slice(5).map(([, amount]) => amount))]);
    const colors = ['#d1fa68', '#8eaff0', '#e8cd82', '#c798e6', '#70c8b2', '#8a978d'];
    const bins = [];
    for (let date = from; date <= to; date = groupByMonth ? new Date(date.getFullYear(), date.getMonth() + 1, 1) : addDays(date, 1)) {
      const label = groupByMonth ? monthLabel(date) : dateText(localISO(date));
      bins.push({ label, value: byDate.get(groupByMonth ? monthKey(date) : localISO(date)) || 0 });
    }
    const limit = analytics.expenseLimit;
    const percent = limit > 0 ? Math.round(analytics.monthExpense / limit * 1000) / 10 : 0;
    const remaining = limit - analytics.monthExpense;
    const fmt = value => dashboardMoney.format(value) + ' ₽';
    return `
      <div class="ios-segments" aria-label="Период финансов">${[['day','Сегодня'],['week','Неделя'],['month','Месяц'],['year','Год']].map(([id, label]) => `<button type="button" data-ios-finance-period="${id}" aria-pressed="${id === financeOverviewPeriod}">${label}</button>`).join('')}</div>
      <section class="ios-panel ios-highlight">
        <div class="ios-panel-heading"><h2>${headingIcon('wallet', 'Расходы')}</h2><label class="ios-inline-picker"><span class="ios-sr">Месяц</span><select id="financeMonthPicker">${monthsForSelect().map(key => `<option value="${key}" ${key === analytics.selectedMonth ? 'selected' : ''}>${escapeHtml(monthName(key))}</option>`).join('')}</select></label></div>
        <div class="ios-budget-values">
          <div><small>Потрачено за месяц</small><strong>${fmt(analytics.monthExpense)}</strong></div>
          <div><small>Лимит на месяц</small><strong>${limit > 0 ? fmt(limit) : 'Не задан'}</strong></div>
        </div>
        <button id="editExpenseLimit" type="button" class="link-btn">Изменить лимит</button>
        ${limit > 0 ? `<progress class="ios-progress" value="${Math.min(100, Math.max(0, percent))}" max="100" aria-label="Использовано бюджета"></progress><div class="ios-split"><small>Использовано: ${numberText(percent)}%</small><small class="${remaining < 0 ? 'ios-negative' : 'ios-positive'}">${remaining < 0 ? 'Сверх лимита: ' : 'Осталось: '}${fmt(Math.abs(remaining))}</small></div>` : ''}
      </section>
      <h2 class="finance-period-title">Итоги · ${escapeHtml(periodLabel)}</h2>
      <div class="ios-grid">
        <section class="ios-panel ios-stat"><span class="ios-icon-tile">${uiIcon('trend')}</span><div><small>Доходы</small><strong class="ios-positive">${fmt(income)}</strong></div></section>
        <section class="ios-panel ios-stat"><span class="ios-icon-tile ios-negative">${uiIcon('minus')}</span><div><small>Расходы</small><strong class="ios-negative">${fmt(expense)}</strong></div></section>
      </div>
      <section class="ios-panel aos-expense-structure"><div class="ios-panel-heading"><h2>Структура расходов</h2><small>${fmt(expense)}</small></div>
        ${rows.length && expense > 0 ? `<div class="ios-stacked" aria-hidden="true">${rows.map(([, value], index) => `<i style="flex:${Math.max(0, value / expense)};background:${colors[index]}"></i>`).join('')}</div>
        <ul class="ios-category-list">${rows.map(([label, value], index) => `<li><i style="background:${colors[index]}"></i><span>${escapeHtml(label)}</span><strong>${fmt(value)}</strong><small>${numberText(value / expense * 100)}%</small></li>`).join('')}</ul>` : '<p>За этот период расходов нет.</p>'}
      </section>
      ${expenseTrendMarkup(analytics.selectedMonth)}
      <p class="ios-panel ios-notice aos-expense-notice">${uiIcon('transfer')}<span>Переводы между своими счетами учитываются отдельно от доходов и расходов.</span></p>`;
  }

  function renderFinance() {
    ensureRecurringObligations();
    const analytics = getFinanceAnalytics(financeSelectedMonth);
    app.innerHTML = `
      <section class="tabs finance-tabs">
        ${[['overview', 'Обзор'], ['operations', 'Операции'], ['accounts', 'Счета'], ['obligations', 'Платежи']].map(([key, label]) => `<button class="tab ${financeTab === key ? 'active' : ''}" type="button" data-finance-tab="${key}">${label}</button>`).join('')}
      </section>
      ${financeTab === 'overview' ? financePeriodOverview(analytics) : ''}
      <div id="financeTabContent">${financeTabContent(financeTab, analytics)}</div>
    `;
    bindCommon();
    $$('[data-finance-tab]').forEach(button => button.addEventListener('click', () => { financeTab = button.dataset.financeTab; renderFinance(); }));
    $$('[data-ios-finance-period]').forEach(button => button.addEventListener('click', () => { financeOverviewPeriod = button.dataset.iosFinancePeriod; if (financeOverviewPeriod === 'year') expenseChartPeriod = 'year'; else if (expenseChartPeriod === 'year') expenseChartPeriod = '7d'; renderFinance(); }));

    bindFinanceActions();
    bindExpenseTrend();
  }

  function expenseLimitForMonth(key) {
    return Number(state.profile.monthlyExpenseLimits?.[key] ?? state.profile.monthlyExpenseLimit) || 0;
  }

  function openExpenseLimit() {
    const key = financeSelectedMonth || monthKey(new Date());
    const current = expenseLimitForMonth(key);
    openModal('Лимит расходов', `
      <label class="field">${escapeHtml(monthName(key))}
        <input name="expenseLimit" type="number" inputmode="decimal" min="0" step="0.01" required value="${current}">
      </label>
      <p class="ios-tool-note">Укажи 0, чтобы отключить лимит на этот месяц.</p>
    `, form => {
      const value = form.elements.expenseLimit.valueAsNumber;
      if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value * 100))) return false;
      state.profile.monthlyExpenseLimits = { ...state.profile.monthlyExpenseLimits, [key]: Math.round(value * 100) / 100 };
      return true;
    }, { dialogClass: 'ios-finance-tool-dialog' });
  }

  function openFinanceCapital() {
    const analytics = getFinanceAnalytics(financeSelectedMonth);
    const series = estimatedCapitalSeries(6);
    const target = Number(state.profile.capitalTarget) || 0;
    const progress = target > 0 ? Math.max(0, Math.min(100, Math.round(analytics.capital / target * 100))) : 0;
    openModal('Динамика капитала', `
      <section class="ios-panel">
        <p class="ios-tool-note">Оценка динамики по операциям за 6 месяцев</p>
        ${heroSparkline(series)}
        ${analytics.debt > 0 ? `<div class="ios-split"><span>Чистый капитал с учётом долгов</span><strong>${money(analytics.capital)}</strong></div>` : ''}
        ${target > 0 ? `<div class="ios-split"><span>Цель по капиталу · ${money(target)}</span><strong>${progress}%</strong></div>
          <progress class="ios-progress" aria-label="Цель по капиталу" max="100" value="${progress}"></progress>` : ''}
      </section>
    `, null, { hideActions: true, dialogClass: 'ios-finance-tool-dialog' });
  }

  function openFinanceIncomeTarget() {
    const initialMonth = financeSelectedMonth || monthKey(new Date());
    const markup = key => {
      const plan = getIncomeTargetForMonth(key);
      const actual = monthMetrics(key).income;
      const number = value => dashboardMoney.format(value) + ' ₽';
      return `<section class="ios-panel">
        <label class="field">Месяц<select id="incomeReviewMonth">${monthsForSelect().map(month =>
          `<option value="${month}" ${month === key ? 'selected' : ''}>${escapeHtml(monthName(month))}</option>`).join('')}</select></label>
        <div class="ios-split"><span>Цель дохода</span><strong>${number(plan)}</strong></div>
        <div class="ios-split"><span>Фактический доход</span><strong>${number(actual)}</strong></div>
        ${plan > 0 ? `<progress class="ios-progress" aria-label="Выполнение цели дохода" max="100" value="${Math.max(0, Math.min(100, actual / plan * 100))}"></progress>
          <div class="ios-split"><span>${actual < plan ? 'До цели' : actual > plan ? 'Сверх цели' : 'Цель достигнута'}</span><strong class="${actual < plan ? 'ios-negative' : 'ios-positive'}">${number(Math.abs(actual - plan))}</strong></div>` : '<p>На этот месяц цель не задана.</p>'}
      </section>`;
    };
    const renderMonth = key => {
      modalBody.innerHTML = markup(key);
      $('#incomeReviewMonth').addEventListener('change', event => { renderMonth(event.target.value); $('#incomeReviewMonth').focus(); });
    };
    openModal('Цель по доходу', '', null, { hideActions: true, dialogClass: 'ios-finance-tool-dialog' });
    renderMonth(initialMonth);
  }

  function financeTabContent(tab, analytics) {
    if (tab === 'operations') return renderFinanceOperations();
    if (tab === 'accounts') return renderFinanceAccounts(analytics);
    if (tab === 'obligations') return renderFinanceObligations(analytics);
    return renderFinanceOverview();
  }

  function renderFinanceOverview() {
    const shortcuts = [
      ['openFinanceIncomeTarget', 'target', 'Цель по доходу'],
      ['openMonthCompare', 'chart', 'Сравнение месяцев'],
      ['openFinancialCalendar', 'calendar', 'Финансовый календарь'],
      ['openRecurringRules', 'history', 'Регулярные операции']
    ];
    return `<section class="ios-panel finance-tools-panel" aria-labelledby="financeToolsTitle">
      <h2 id="financeToolsTitle">Инструменты</h2>
      <div class="finance-tool-list">${shortcuts.map(([id, icon, label]) =>
        `<button class="ios-shortcut" type="button" id="${id}"><span class="ios-icon-tile">${uiIcon(icon)}</span><span>${label}</span>${uiIcon('arrow')}</button>`).join('')}</div>
    </section>`;
  }

  function monthComparisonMarkup() {
    const currentMetrics = monthMetrics(financeCompareCurrent);
    const baseMetrics = monthMetrics(financeCompareBase);
    const currentMonthOptions = monthsForSelect().map(key => `<option value="${key}" ${key === financeCompareCurrent ? 'selected' : ''}>${escapeHtml(monthName(key))}</option>`).join('');
    const baseMonthOptions = monthsForSelect().map(key => `<option value="${key}" ${key === financeCompareBase ? 'selected' : ''}>${escapeHtml(monthName(key))}</option>`).join('');
    const categoryKeys = new Set([...currentMetrics.categories.keys(), ...baseMetrics.categories.keys()]);
    const categoryCompare = [...categoryKeys].map(key => {
      const current = Number(currentMetrics.categories.get(key) || 0);
      const base = Number(baseMetrics.categories.get(key) || 0);
      return { key, label: categoryLabel(key), current, base, delta: current - base, percent: percentageChange(current, base) };
    }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 8);
    return `<div class="compare-panel compact-compare">
      <div class="compare-selects"><label>Основной месяц<select id="compareCurrent">${currentMonthOptions}</select></label><span>к</span><label>Месяц сравнения<select id="compareBase">${baseMonthOptions}</select></label></div>
      <div class="comparison-grid">
        <div><small>Доход</small><strong>${money(currentMetrics.income)}</strong>${compareSentence('Доходы', currentMetrics.income, baseMetrics.income)}</div>
        <div><small>Расход</small><strong>${money(currentMetrics.expense)}</strong>${compareSentence('Расходы', currentMetrics.expense, baseMetrics.expense, true)}</div>
        <div><small>Зарплата</small><strong>${money(currentMetrics.salary)}</strong>${compareSentence('Зарплата', currentMetrics.salary, baseMetrics.salary)}</div>
        <div><small>Доходы минус расходы</small><strong>${money(currentMetrics.net)}</strong>${compareSentence('Разница доходов и расходов', currentMetrics.net, baseMetrics.net)}</div>
      </div>
      ${categoryCompare.length ? `<div class="category-compare"><h3>Изменения по категориям</h3>${categoryCompare.map(row => `<div class="category-delta"><span>${escapeHtml(row.label)}<small>${money(row.base)} → ${money(row.current)}</small></span><b class="${row.percent === null ? 'ios-tool-note' : row.delta <= 0 ? 'positive' : 'negative'}">${row.percent === null ? 'нет базы' : `${row.delta > 0 ? '+' : '−'}${Math.abs(row.percent)}%`}</b></div>`).join('')}</div>` : '<div class="item-meta">Нет расходов для сравнения категорий.</div>'}
    </div>`;
  }

  function openMonthComparisonModal() {
    openModal('Сравнение периодов', monthComparisonMarkup(), null, { hideActions: true, dialogClass: 'ios-finance-tool-dialog' });
    const bind = () => {
      const current = $('#compareCurrent');
      const base = $('#compareBase');
      if (current) current.value = financeCompareCurrent;
      if (base) base.value = financeCompareBase;
      current?.addEventListener('change', () => { financeCompareCurrent = current.value; modalBody.innerHTML = monthComparisonMarkup(); bind(); });
      base?.addEventListener('change', () => { financeCompareBase = base.value; modalBody.innerHTML = monthComparisonMarkup(); bind(); });
    };
    bind();
  }

  function renderFinanceOperations() {
    const ordered = state.transactions.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
    return `
      <div class="ios-finance-actions" aria-label="Новая операция">
        ${[['income','plus','Доход'],['expense','minus','Расход'],['transfer','transfer','Перевод']].map(([type,icon,label]) =>
          `<button class="ios-shortcut" type="button" data-add-transaction="${type}">${uiIcon(icon)}<span>${label}</span></button>`).join('')}
      </div>
      <section class="ios-panel ios-finance-register">
        <div class="section-head"><h2>История операций</h2><span class="badge">${ordered.length}</span></div>
        <div class="list ios-finance-list">${ordered.length ? ordered.map(transactionItem).join('') : empty('Добавьте первый доход или расход.')}</div>
      </section>`;
  }

  function transactionItem(tx) {
    const account = state.accounts.find(item => item.id === tx.accountId);
    const project = state.projects.find(item => item.id === tx.projectId);
    const category = categoryLabel(tx.category);
    const sign = tx.type === 'expense' ? '−' : '+';
    return `
      <div class="ios-finance-row">
        <span class="ios-icon-tile ${tx.type === 'expense' ? 'ios-negative' : ''}">${uiIcon(tx.type === 'expense' ? 'minus' : 'plus')}</span>
        <div class="item-main">
          <div class="item-title">${escapeHtml(tx.title)}</div>
          <div class="item-meta">${category !== tx.title ? escapeHtml(category) + ' · ' : ''}${dateText(tx.date)}${account ? ` · ${escapeHtml(account.name)}` : ''}${project ? ` · ${escapeHtml(project.name)}` : ''}${tx.type === 'expense' ? ` · ${tx.necessity === 'required' ? 'обязательная' : tx.necessity === 'optional' ? 'необязательная' : 'характер не указан'}${tx.scope === 'work' ? ' · рабочая' : ''}` : ''}</div>
          ${tx.notes ? `<div class="item-note">${escapeHtml(tx.notes)}</div>` : ''}
        </div>
        <div class="amount-block">
          <strong class="${tx.type === 'expense' ? 'negative' : 'positive'}">${sign}${money(tx.amount)}</strong>
          <div class="item-actions">
            <button class="mini-btn edit-transaction" type="button" aria-label="Изменить операцию" data-id="${tx.id}">✎</button>
            <button class="mini-btn delete-transaction" type="button" aria-label="Удалить операцию" data-id="${tx.id}">×</button>
          </div>
        </div>
      </div>`;
  }

  function renderFinanceAccounts(analytics) {
    const accounts = [...state.accounts].sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)));
    return `
      <section class="ios-panel ios-highlight finance-balance-summary" aria-labelledby="financeBalanceTitle">
        <div class="section-head"><h2 class="ios-heading-icon" id="financeBalanceTitle">${headingIcon('wallet', 'Все счета')}</h2><button class="link-btn" type="button" id="addAccount">Добавить</button></div>
        <small>Общий остаток</small>
        <strong class="finance-balance-total">${money(analytics.assets)}</strong>
        ${accounts.length ? `<ul class="finance-balance-list">${accounts.map(accountItem).join('')}</ul>` : empty('Добавьте карту, наличные или накопительный счёт.')}
        <button id="openFinanceCapital" class="ios-shortcut" type="button">${uiIcon('trend')}<span>Динамика капитала</span>${uiIcon('arrow')}</button>
      </section>`;
  }

  function accountItem(account) {
    const cushion = isCushionAccount(account);
    return `<li class="ios-finance-row ${cushion ? 'cushion-account' : ''}">
      <span class="ios-icon-tile">${uiIcon(cushion ? 'shield' : account.type === 'investment' ? 'trend' : 'wallet')}</span>
      <div class="item-main"><div class="item-title">${escapeHtml(account.name)}</div><div class="item-meta">${[account.isDefault ? 'Основной счёт' : cushion ? 'Финансовая подушка' : account.type === 'investment' || /инвестиц/i.test(account.name) ? 'На пополнение брокера' : null, accountTypeText(account.type)].filter(Boolean).join(' · ')}</div></div>
      <div class="amount-block"><strong>${money(account.balance)}</strong><div class="item-actions"><button class="mini-btn edit-account" type="button" aria-label="Изменить счёт" data-id="${account.id}">✎</button><button class="mini-btn delete-account" type="button" aria-label="Удалить счёт" data-id="${account.id}">×</button></div></div>
    </li>`;
  }

  function renderFinanceObligations(analytics) {
    const open = state.obligations.filter(item => item.status === 'open').sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
    const closed = state.obligations.filter(item => item.status !== 'open').sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || '')).slice(0, 10);
    return `
      <section class="ios-panel ios-finance-register ios-grid ios-finance-kpis" aria-label="Сводка платежей">
        <div><small>Ожидаемые поступления</small><strong class="positive">${money(analytics.expected)}</strong></div>
        <div><small>Открытые долги</small><strong class="negative">${money(analytics.debt)}</strong></div>
      </section>
      <section class="ios-panel ios-finance-register">
        <div class="section-head"><h2>Открытые</h2><button class="link-btn" type="button" id="addObligation">Добавить</button></div>
        <div class="list ios-finance-list">${open.length ? open.map(obligationItem).join('') : '<p class="home-empty">Открытых платежей и поступлений нет.</p>'}</div>
      </section>
      ${closed.length ? `<section class="ios-panel ios-finance-register"><div class="section-head"><h2>Закрытые</h2></div><div class="list ios-finance-list">${closed.map(obligationItem).join('')}</div></section>` : ''}`;
  }

  function obligationItem(item) {
    const overdue = item.status === 'open' && item.dueDate && item.dueDate < todayISO();
    return `<div class="ios-finance-row ${overdue ? 'overdue' : ''}">
      <span class="ios-icon-tile ${item.type === 'expected' ? '' : 'ios-negative'}">${uiIcon(item.type === 'expected' ? 'plus' : 'card')}</span>
      <div class="item-main">
        <div class="item-title">${escapeHtml(item.title)}</div>
        <div class="item-meta">${obligationTypeText(item.type)} · ${dateText(item.dueDate)}${item.status === 'received' ? ' · Получено' : item.status !== 'open' ? ' · Оплачено' : overdue ? ' · Просрочено' : ''}</div>
      </div>
      <div class="amount-block">
        <strong class="${item.type === 'expected' ? 'positive' : 'negative'}">${money(item.amount)}</strong>
        <div class="item-actions">
          ${item.status === 'open' ? `<button class="mini-btn settle-obligation" type="button" data-id="${item.id}" title="Закрыть">✓</button>` : ''}
          <button class="mini-btn edit-obligation" type="button" aria-label="Изменить платёж" data-id="${item.id}">✎</button>
          <button class="mini-btn delete-obligation" type="button" aria-label="Удалить платёж" data-id="${item.id}">×</button>
        </div>
      </div>
    </div>`;
  }

  function bindFinanceActions() {
    $('#editExpenseLimit')?.addEventListener('click', openExpenseLimit);
    $('#financeMonthPicker')?.addEventListener('change', event => { financeSelectedMonth = event.target.value || financeSelectedMonth; renderFinance(); });
    $('#openFinanceIncomeTarget')?.addEventListener('click', openFinanceIncomeTarget);
    $('#openFinanceCapital')?.addEventListener('click', openFinanceCapital);
    $('#openMonthCompare')?.addEventListener('click', openMonthComparisonModal);
    $('#openFinancialCalendar')?.addEventListener('click', () => openFinancialCalendar(financeSelectedMonth));
    $('#openRecurringRules')?.addEventListener('click', openRecurringRules);
    $$('[data-add-transaction]').forEach(button => button.addEventListener('click', () => openHomeOperation(button.dataset.addTransaction)));
    $$('[data-finance-tab-jump]').forEach(button => button.addEventListener('click', () => { financeTab = button.dataset.financeTabJump; renderFinance(); }));
    $('#addAccount')?.addEventListener('click', () => openAccountModal());
    $('#addObligation')?.addEventListener('click', () => openObligationModal());
    $$('.edit-transaction').forEach(button => button.addEventListener('click', () => openTransactionModal(state.transactions.find(item => item.id === button.dataset.id))));
    $$('.delete-transaction').forEach(button => button.addEventListener('click', () => deleteTransaction(button.dataset.id)));
    $$('.edit-account').forEach(button => button.addEventListener('click', () => openAccountModal(state.accounts.find(item => item.id === button.dataset.id))));
    $$('.delete-account').forEach(button => button.addEventListener('click', () => deleteAccount(button.dataset.id)));
    $$('.edit-obligation').forEach(button => button.addEventListener('click', () => openObligationModal(state.obligations.find(item => item.id === button.dataset.id))));
    $$('.delete-obligation').forEach(button => button.addEventListener('click', () => removeItem('obligations', button.dataset.id)));
    $$('.settle-obligation').forEach(button => button.addEventListener('click', () => openSettlementModal(state.obligations.find(item => item.id === button.dataset.id))));
  }

  function renderProjects() {
    const visible = state.projects.filter(project => projectFilter === 'archive' ? project.status === 'completed' : project.status !== 'completed');
    const activeClients = visible.filter(project => project.type === 'client');
    const ownProjects = visible.filter(project => project.type !== 'client');
    app.innerHTML = `
      <section class="tabs project-tabs">
        <button class="tab ${projectFilter === 'active' ? 'active' : ''}" type="button" data-project-filter="active">Активные</button>
        <button class="tab ${projectFilter === 'archive' ? 'active' : ''}" type="button" data-project-filter="archive">Архив</button>
      </section>
      ${activeClients.length ? `<section class="section compact-section"><div class="section-head"><h2>Клиенты</h2><span class="badge">${activeClients.length}</span></div><div class="list project-list">${activeClients.map(projectItem).join('')}</div></section>` : ''}
      ${ownProjects.length ? `<section class="section compact-section"><div class="section-head"><h2>Собственные проекты</h2><span class="badge">${ownProjects.length}</span></div><div class="list project-list">${ownProjects.map(projectItem).join('')}</div></section>` : ''}
      ${!visible.length ? empty(projectFilter === 'archive' ? 'В архиве пока нет проектов.' : 'Добавьте первый клиентский или собственный проект.') : ''}
      <button class="btn primary full add-project-button" type="button" id="addProject">＋ Новый проект</button>`;
    bindCommon();
    $$('[data-project-filter]').forEach(button => button.addEventListener('click', () => { projectFilter = button.dataset.projectFilter; renderProjects(); }));
    $('#addProject')?.addEventListener('click', () => openProjectModal());
  }

  function projectItem(project) {
    const monthStart = startOfMonth(new Date());
    const monthEnd = endOfMonth(new Date());
    const actual = sum(state.transactions.filter(tx => tx.type === 'income' && tx.projectId === project.id && dateInRange(tx.date, monthStart, monthEnd)).map(tx => tx.amount));
    const overdue = project.paymentStatus === 'overdue' || (project.paymentStatus === 'waiting' && project.paymentDate && project.paymentDate < todayISO());
    const projectPercent = project.value > 0 ? Math.max(0, Math.min(100, Math.round(actual / project.value * 100))) : 0;
    return `<div class="card project-card ${overdue ? 'overdue-card' : ''}" style="--project-progress:${projectPercent}%">
      <div class="project-card-head"><div><div class="item-title">${escapeHtml(project.name)}</div><div class="item-meta">${projectTypeText(project.type)}</div></div><strong>${money(project.value)}</strong></div>
      <div class="project-compact-stats">
        <span><small>Получено</small><b>${money(actual)}</b></span>
        <span><small>Ожидается</small><b>${money(project.value)}</b></span>
        <span><small>Статус</small><b>${projectStatusText(project.status)}</b></span>
      </div>
      ${project.paymentDate ? `<div class="project-date-row"><span>Следующая оплата</span><b>${dateText(project.paymentDate)}</b></div>` : ''}
      ${project.next ? `<div class="project-next">${escapeHtml(project.next)}</div>` : ''}
      <div class="project-footer"><span class="item-meta">${paymentStatusText(project.paymentStatus)}</span><div class="item-actions"><button class="mini-btn edit-project" type="button" data-id="${project.id}" aria-label="Редактировать">✎</button><button class="mini-btn delete-project" type="button" data-id="${project.id}" aria-label="Удалить">×</button></div></div>
    </div>`;
  }

  function projectTypeText(type) {
    return ({ client: 'Клиент', job: 'Работа', personal: 'Личный проект' })[type] || 'Проект';
  }

  function getWeekDays(date = new Date()) {
    const start = startOfWeek(date);
    const labels = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
    return Array.from({ length: 7 }, (_, index) => {
      const day = addDays(start, index);
      return { iso: localISO(day), label: labels[index], date: day };
    });
  }

  function habitStreak(habit) {
    let streak = 0;
    const today = todayISO();
    for (let index = 0; index < 730; index += 1) {
      const date = addDays(new Date(), -index);
      if (!(habit.schedule || []).includes(date.getDay())) continue;
      const iso = localISO(date);
      if (habit.logs?.[iso]) streak += 1;
      else if (iso === today) continue;
      else break;
    }
    return streak;
  }

  function habitMonthPercent(habit) {
    const now = new Date();
    let planned = 0;
    let completed = 0;
    for (let day = 1; day <= now.getDate(); day += 1) {
      const date = new Date(now.getFullYear(), now.getMonth(), day);
      if ((habit.schedule || []).includes(date.getDay())) {
        planned += 1;
        if (habit.logs?.[localISO(date)]) completed += 1;
      }
    }
    return planned ? Math.round(completed / planned * 100) : 100;
  }

  function goalCurrent(goal) {
    const analytics = getFinanceAnalytics();
    if (goal.autoSource === 'capital') return analytics.capital;
    if (goal.autoSource === 'monthlyIncome') return analytics.monthIncome;
    return Number(goal.current || 0);
  }

  function goalItem(goal) {
    const current = goalCurrent(goal);
    const target = Number(goal.target);
    const percent = target > 0 ? Math.round(current / target * 100) : null;
    const bar = Math.max(0, Math.min(100, percent || 0));
    const format = value => rubleFormat.format(value) + (goal.unit ? ' ' + escapeHtml(goal.unit) : '');
    const pace = target > 0 ? goalPace(goal, current, bar) : null;
    const id = escapeHtml(goal.id);
    return `<article class="ios-goal-row">
      <div class="ios-goal-head">
        <span class="ios-icon-tile">${uiIcon(goal.autoSource === 'monthlyIncome' ? 'trend' : goal.autoSource === 'capital' ? 'wallet' : 'target')}</span>
        <h3>${escapeHtml(goal.title)}</h3>
        ${percent !== null ? `<strong class="ios-goal-percent">${percent}%</strong>` : ''}
      </div>
      <div class="ios-goal-amount"><strong>${format(current)}</strong><small>${target > 0 ? 'из ' + format(target) : 'Ориентир не задан'}</small></div>
      ${percent !== null ? `<progress class="ios-progress" max="100" value="${bar}" aria-label="Прогресс цели"></progress>` : ''}
      <div class="ios-goal-meta">
        ${goal.autoSource === 'monthlyIncome' ? `<small>Доход · ${escapeHtml(monthName(monthKey(new Date())))}</small>` : ''}
        ${goal.deadline ? `<small>До ${longDateText(goal.deadline)}</small>` : ''}
        ${percent !== null && percent >= 100 ? '<small class="ios-positive">Цель достигнута</small>' : goal.deadline && goal.autoSource !== 'monthlyIncome' && pace ? `<small class="compare ${pace.cls}">${pace.text}</small>` : ''}
      </div>
      ${goal.nextAction ? `<p>${escapeHtml(goal.nextAction)}</p>` : ''}
      <div class="ios-goal-actions">
        <button type="button" class="edit-goal" data-id="${id}">Изменить</button>
        <button type="button" class="delete-goal" data-id="${id}">Удалить</button>
      </div>
    </article>`;
  }

  function habitItem(habit) {
    const days = getWeekDays();
    const week = habitWeekStatsFor(habit, new Date());
    const today = todayISO();
    const streak = habitStreak(habit);
    const monthPercent = habitMonthPercent(habit);
    return `<article class="card habit-card habit-widget draggable-card" draggable="true" data-habit-id="${habit.id}">
      <div class="habit-widget-head">
        <div class="habit-widget-title"><span class="habit-widget-icon">${streak > 0 ? '🔥' : '✓'}</span><div><small>${habit.pinned ? 'Закреплено' : 'Привычка'}</small><h3>${escapeHtml(habit.title)}</h3></div></div>
        <div class="habit-widget-streak"><strong>${streak}</strong><small>дн.</small></div>
        <button class="habit-more" type="button" data-id="${habit.id}" aria-label="Действия с привычкой">•••</button>
      </div>
      <div class="habit-widget-score"><div><strong>${week.completed}</strong><span> / ${week.planned}</span><small>на этой неделе</small></div><b>${week.rate}%</b></div>
      <div class="habit-orb-grid">${days.map(day => {
        const scheduled = (habit.schedule || []).includes(day.date.getDay());
        const done = Boolean(habit.logs?.[day.iso]);
        const future = day.iso > today;
        return `<button class="habit-day habit-day-orb ${scheduled ? 'scheduled' : 'not-scheduled'} ${done ? 'done' : ''} ${day.iso === today ? 'today' : ''}" type="button" data-id="${habit.id}" data-date="${day.iso}" ${!scheduled || future ? 'disabled' : ''}><span class="habit-orb">${done ? '✓' : ''}</span><small>${day.label}</small></button>`;
      }).join('')}</div>
      <div class="habit-widget-footer"><span>Месяц</span><strong>${monthPercent}%</strong></div>
      <div class="premium-progress compact"><i style="width:${monthPercent}%"></i></div>
      <div class="habit-card-actions-panel" data-habit-panel="${habit.id}" hidden>
        <button class="mini-btn habit-history-btn" type="button" data-id="${habit.id}" aria-label="История привычки">▦</button>
        <button class="mini-btn move-habit" type="button" data-id="${habit.id}" data-direction="up" aria-label="Переместить выше">↑</button>
        <button class="mini-btn move-habit" type="button" data-id="${habit.id}" data-direction="down" aria-label="Переместить ниже">↓</button>
        <button class="mini-btn pin-habit" type="button" data-id="${habit.id}" aria-label="Закрепить">${habit.pinned ? '★' : '☆'}</button>
        <button class="mini-btn edit-habit" type="button" data-id="${habit.id}" aria-label="Редактировать">✎</button>
        <button class="mini-btn delete-habit" type="button" data-id="${habit.id}" aria-label="Удалить">×</button>
      </div>
    </article>`;
  }

  function habitWeekStatsFor(habit, date = new Date()) {
    let planned = 0, completed = 0;
    getWeekDays(date).forEach(day => {
      if ((habit.schedule || []).includes(day.date.getDay())) {
        planned += 1;
        if (habit.logs?.[day.iso]) completed += 1;
      }
    });
    return { planned, completed, rate: planned ? Math.round(completed / planned * 100) : 100 };
  }

  function habitWeekHistoryRows(habit, count = 8) {
    const currentStart = startOfWeek(new Date());
    return Array.from({ length: count }, (_, index) => {
      const weekDate = addDays(currentStart, -index * 7);
      const days = getWeekDays(weekDate);
      const stats = habitWeekStatsFor(habit, weekDate);
      return { start: days[0].date, end: days[6].date, days, ...stats };
    });
  }

  function openHabitHistory(habit) {
    if (!habit) return;
    const rows = habitWeekHistoryRows(habit, 10);
    openModal(`История: ${habit.title}`, `
      <div class="habit-history-summary"><div><small>Текущая серия</small><strong>${habitStreak(habit)} дн.</strong></div><div><small>Текущий месяц</small><strong>${habitMonthPercent(habit)}%</strong></div></div>
      <div class="habit-week-history-list">${rows.map((row, index) => `<section class="habit-week-row"><div class="habit-week-row-head"><div><strong>${index === 0 ? 'Текущая неделя' : `${row.start.getDate()} ${new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(row.start)} - ${row.end.getDate()} ${new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(row.end)}`}</strong><small>${row.completed} из ${row.planned} · ${row.rate}%</small></div><span class="badge">${row.rate}%</span></div><div class="habit-week-history-days">${row.days.map(day => { const scheduled = (habit.schedule || []).includes(day.date.getDay()); return `<span class="${scheduled ? 'scheduled' : 'off'} ${habit.logs?.[day.iso] ? 'done' : ''}"><b>${day.label}</b><small>${day.date.getDate()}</small></span>`; }).join('')}</div></section>`).join('')}</div>
    `, null, { hideActions: true });
  }

  function habitHeatmap(habit) {
    const days = Array.from({ length: 28 }, (_, index) => localISO(addDays(new Date(), index - 27)));
    return `<div class="mini-heatmap" aria-label="История за 28 дней">${days.map(iso => `<span class="${habit.logs?.[iso] ? 'done' : ''}" title="${iso}"></span>`).join('')}</div>`;
  }


  function lifeTypeTitle(type) {
    if (type === 'dream') return 'Мечты';
    return ({ travel: 'Путешествия', wish: 'Желания', goal: 'Цели', done: 'Выполнено' })[type] || 'Желания';
  }

  function lifeTypeIcon(type) {
    if (type === 'dream') return '✦';
    return ({ travel: '🌍', wish: '⭐', goal: '🎯', done: '🏆' })[type] || '⭐';
  }

  function lifeStatusText(status) {
    return ({ idea: 'Идея', planned: 'Запланировано', progress: 'В процессе', saved: 'Коплю', done: 'Выполнено' })[status] || 'Идея';
  }

  function lifePriorityText(priority) {
    return ({ high: 'Высокий', medium: 'Средний', low: 'Низкий' })[priority] || 'Средний';
  }

  function lifeItemCard(item) {
    return `<article class="card life-card draggable-card" draggable="true" data-life-id="${item.id}">
      <div class="life-card-head">
        <div class="life-card-title"><span class="life-card-icon" aria-hidden="true">${lifeTypeIcon(item.type)}</span><div><div class="item-title">${escapeHtml(item.title)}</div><div class="item-meta">${escapeHtml(item.category || lifeTypeTitle(item.type))}${item.budget ? ` · ${money(item.budget)}` : ''}</div></div></div>
        <div class="item-actions life-card-actions"><button class="mini-btn move-life-item" type="button" data-id="${item.id}" data-direction="up" aria-label="Переместить выше">↑</button><button class="mini-btn move-life-item" type="button" data-id="${item.id}" data-direction="down" aria-label="Переместить ниже">↓</button><button class="mini-btn edit-life" type="button" data-id="${item.id}" aria-label="Редактировать">✎</button><button class="mini-btn delete-life" type="button" data-id="${item.id}" aria-label="Удалить">×</button></div>
      </div>
      <div class="pill-row life-card-badges"><span class="badge ${item.priority}">${lifePriorityText(item.priority)}</span><span class="badge">${lifeStatusText(item.status)}</span>${item.deadline ? `<span class="badge">до ${longDateText(item.deadline)}</span>` : ''}</div>
      ${item.why ? `<p class="life-note"><b>Почему:</b> ${escapeHtml(item.why)}</p>` : ''}
      ${item.nextStep ? `<div class="life-next"><small>Следующий шаг</small><strong>${escapeHtml(item.nextStep)}</strong></div>` : ''}
      ${item.status !== 'done' && item.type !== 'done' ? `<button class="btn secondary full mark-life-done" type="button" data-id="${item.id}">Отметить выполненным</button>` : ''}
    </article>`;
  }

  function renderLifeMap() {
    const types = ['travel', 'wish', 'dream', 'goal', 'done'];
    const countFor = type => state.lifeMap.filter(item => type === 'done' ? (item.type === 'done' || item.status === 'done') : item.type === type && item.status !== 'done').length;
    app.innerHTML = `
      <section class="life-page-head">
        <button class="life-back" type="button" id="backToTasks" aria-label="Назад">‹ <span>${lifeReturnScreen === 'growth' ? 'Цели' : 'План'}</span></button>
        <div class="life-page-title"><p class="eyebrow">Life Map</p><h2>Карта жизни</h2></div>
        <button class="life-head-add" type="button" id="addLifeHead" aria-label="Добавить запись">+</button>
      </section>

      <section class="card life-summary">
        <div><small>ЦЕЛИ, ЖЕЛАНИЯ И ПОЕЗДКИ</small><h3>Держи важное в одном месте</h3><p>Запиши, зачем тебе это нужно, бюджет и ближайший конкретный шаг.</p></div>
        <button class="btn primary full" type="button" id="addLifeWish">+ Добавить желание</button>
      </section>

      <section class="life-stats">${types.map(type => `<div class="card life-stat"><span>${lifeTypeIcon(type)}</span><div><small>${lifeTypeTitle(type)}</small><strong>${countFor(type)}</strong></div></div>`).join('')}</section>

      <div class="life-board" id="lifeBoard">
        ${state.lifeMapOrder.map(type => {
          const items = state.lifeMap.filter(item => type === 'done' ? (item.type === 'done' || item.status === 'done') : item.type === type && item.status !== 'done').sort((a,b) => Number(a.order || 0) - Number(b.order || 0));
          return `<section class="card life-block draggable-block" draggable="true" data-life-block="${type}">
            <div class="life-block-head"><div><small>${lifeTypeTitle(type).toUpperCase()}</small><h3>${lifeTypeIcon(type)} ${lifeTypeTitle(type)}</h3></div><div class="life-block-controls"><span class="badge">${items.length}</span><button class="mini-btn move-life-block" type="button" data-type="${type}" data-direction="up" aria-label="Переместить блок выше">↑</button><button class="mini-btn move-life-block" type="button" data-type="${type}" data-direction="down" aria-label="Переместить блок ниже">↓</button></div></div>
            <div class="list life-list">${items.length ? items.map(lifeItemCard).join('') : `<div class="life-empty"><span>${lifeTypeIcon(type)}</span><p>${type === 'done' ? 'Здесь появятся выполненные цели и желания.' : 'Пока пусто. Добавь первую запись.'}</p></div>`}</div>
          </section>`;
        }).join('')}
      </div>`;
    $('#backToTasks')?.addEventListener('click', () => switchScreen(lifeReturnScreen));
    $('#addLifeWish')?.addEventListener('click', () => openLifeModal());
    $('#addLifeHead')?.addEventListener('click', () => openLifeModal());
    bindLifeMapActions();
  }

  function openLifeModal(item = null, preset = 'wish') {
    openModal(item ? 'Изменить Life Map' : preset === 'dream' ? 'Новая мечта' : 'Новая запись', `
      <div class="field"><label>Название</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Например, поездка в Японию"></div>
      <div class="form-grid">
        <div class="field"><label>Категория</label><select name="type"><option value="wish" ${(item?.type || preset) === 'wish' ? 'selected' : ''}>Желание</option><option value="dream" ${(item?.type || preset) === 'dream' ? 'selected' : ''}>Мечта</option><option value="travel" ${item?.type === 'travel' ? 'selected' : ''}>Путешествие</option><option value="goal" ${item?.type === 'goal' ? 'selected' : ''}>Цель</option><option value="done" ${item?.type === 'done' ? 'selected' : ''}>Выполнено</option></select></div>
        <div class="field"><label>Приоритет</label><select name="priority"><option value="high" ${item?.priority === 'high' ? 'selected' : ''}>Высокий</option><option value="medium" ${!item || item?.priority === 'medium' ? 'selected' : ''}>Средний</option><option value="low" ${item?.priority === 'low' ? 'selected' : ''}>Низкий</option></select></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Бюджет</label><input name="budget" type="number" min="0" value="${item?.budget ?? 0}"></div>
        <div class="field"><label>Статус</label><select name="status"><option value="idea" ${!item || item?.status === 'idea' ? 'selected' : ''}>Идея</option><option value="planned" ${item?.status === 'planned' ? 'selected' : ''}>Запланировано</option><option value="progress" ${item?.status === 'progress' ? 'selected' : ''}>В процессе</option><option value="saved" ${item?.status === 'saved' ? 'selected' : ''}>Коплю</option><option value="done" ${item?.status === 'done' ? 'selected' : ''}>Выполнено</option></select></div>
      </div>
      <div class="form-grid"><div class="field"><label>Подкатегория</label><input name="category" value="${escapeHtml(item?.category || '')}" placeholder="Финансы, отдых, здоровье"></div><div class="field"><label>Срок</label><input name="deadline" type="date" value="${item?.deadline || ''}"></div></div>
      ${['wish','dream','travel','goal'].includes(item?.type || preset) ? `<div class="field"><label>Выделено из общего фонда, ₽</label><input name="savedAmount" type="number" min="0" step=".01" value="${item?.savedAmount !== undefined ? Number(item.savedAmount) : ''}"></div>` : ''}
      <div class="field"><label>Почему хочу</label><textarea name="why" placeholder="Смысл, мотивация, причина">${escapeHtml(item?.why || '')}</textarea></div>
      <div class="field"><label>Следующий шаг</label><textarea name="nextStep" placeholder="Одно действие, которое продвинет вперёд">${escapeHtml(item?.nextStep || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.title = String(data.title || '').trim();
      data.budget = Number(data.budget || 0);
      data.order = item?.order ?? state.lifeMap.length;
      if (!data.title) return false;
      const allocation = form.elements.savedAmount;
      if (allocation) {
        data.savedAmount = allocation.value === '' ? '' : allocation.valueAsNumber;
        const kind = rLifeKind({type:data.type,originalType:item?.originalType});
        const fund = rCoverFund(kind === 'wish');
        const alreadyAllocated = sum(state.lifeMap.filter(entry => entry.id !== item?.id && entry.status !== 'done' && rLifeKind(entry) === kind).map(entry => entry.savedAmount));
        if (data.savedAmount > 0 && data.status !== 'done' && (!fund || data.savedAmount + alreadyAllocated > fund.balance || data.budget > 0 && data.savedAmount > data.budget)) {
          allocation.setCustomValidity('Распределённая сумма превышает остаток фонда или стоимость цели.');
          allocation.reportValidity();
          form.addEventListener('input', () => allocation.setCustomValidity(''), {once:true});
          return false;
        }
      }
      if (data.status === 'done') { data.originalType = item?.originalType || (data.type !== 'done' ? data.type : item?.type); data.type = 'done'; data.completedAt = item?.completedAt || new Date().toISOString(); }
      if (item) Object.assign(item, data); else state.lifeMap.unshift({ id: uid(), ...data, createdAt: new Date().toISOString() });
      return true;
    });
  }

  function moveOrderedItem(items, id, direction) {
    const ordered = items.slice().sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    const index = ordered.findIndex(item => item.id === id);
    const nextIndex = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || nextIndex < 0 || nextIndex >= ordered.length) return false;
    [ordered[index], ordered[nextIndex]] = [ordered[nextIndex], ordered[index]];
    ordered.forEach((item, order) => { item.order = order; });
    return true;
  }

  function moveLifeBlock(type, direction) {
    const index = state.lifeMapOrder.indexOf(type);
    const nextIndex = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || nextIndex < 0 || nextIndex >= state.lifeMapOrder.length) return;
    [state.lifeMapOrder[index], state.lifeMapOrder[nextIndex]] = [state.lifeMapOrder[nextIndex], state.lifeMapOrder[index]];
    saveState();
    render();
  }

  function bindLifeMapActions() {
    $$('.edit-life').forEach(button => button.addEventListener('click', () => openLifeModal(state.lifeMap.find(item => item.id === button.dataset.id))));
    $$('.delete-life').forEach(button => button.addEventListener('click', () => removeItem('lifeMap', button.dataset.id)));
    $$('.mark-life-done').forEach(button => button.addEventListener('click', () => { const item = state.lifeMap.find(entry => entry.id === button.dataset.id); if (!item) return; item.status = 'done'; item.originalType ||= item.type; item.type = 'done'; item.completedAt = new Date().toISOString(); saveState(); render(); }));
    $$('.move-life-block').forEach(button => button.addEventListener('click', event => { event.stopPropagation(); moveLifeBlock(button.dataset.type, button.dataset.direction); }));
    $$('.move-life-item').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      const item = state.lifeMap.find(entry => entry.id === button.dataset.id);
      if (!item) return;
      const group = state.lifeMap.filter(entry => item.type === 'done' ? (entry.type === 'done' || entry.status === 'done') : entry.type === item.type && entry.status !== 'done');
      if (moveOrderedItem(group, item.id, button.dataset.direction)) { saveState(); render(); }
    }));
    bindLifeDragAndDrop();
  }

  function bindLifeDragAndDrop() {
    let draggedBlock = null, draggedItem = null;
    $$('.draggable-block').forEach(block => {
      block.addEventListener('dragstart', event => { if (event.target.closest('.life-card')) return; draggedBlock = block.dataset.lifeBlock; block.classList.add('dragging'); });
      block.addEventListener('dragend', () => { draggedBlock = null; block.classList.remove('dragging'); });
      block.addEventListener('dragover', event => { if (!draggedBlock) return; event.preventDefault(); });
      block.addEventListener('drop', event => { if (!draggedBlock) return; event.preventDefault(); const target = block.dataset.lifeBlock; const order = state.lifeMapOrder.filter(type => type !== draggedBlock); order.splice(order.indexOf(target) + (order.indexOf(target) < state.lifeMapOrder.indexOf(draggedBlock) ? 0 : 1), 0, draggedBlock); state.lifeMapOrder = order; saveState(); render(); });
    });
    $$('.life-card').forEach(card => {
      card.addEventListener('dragstart', () => { draggedItem = card.dataset.lifeId; card.classList.add('dragging'); });
      card.addEventListener('dragend', () => { draggedItem = null; card.classList.remove('dragging'); });
      card.addEventListener('dragover', event => { if (draggedItem) event.preventDefault(); });
      card.addEventListener('drop', event => { if (!draggedItem) return; event.preventDefault(); const from = state.lifeMap.find(item => item.id === draggedItem); const to = state.lifeMap.find(item => item.id === card.dataset.lifeId); if (!from || !to || from.id === to.id) return; const ids = state.lifeMap.map(item => item.id).filter(id => id !== from.id); ids.splice(ids.indexOf(to.id), 0, from.id); state.lifeMap.forEach(item => { item.order = ids.indexOf(item.id); }); saveState(); render(); });
    });
  }


  function daysUntil(dateValue) {
    if (!dateValue) return 0;
    return Math.max(0, Math.ceil((new Date(dateValue + 'T00:00:00').getTime() - new Date(todayISO() + 'T00:00:00').getTime()) / 86400000));
  }

  function moneyToSalaryModel(analytics = getFinanceAnalytics(), override = {}) {
    const nextDate = override.nextSalaryDate ?? state.profile.nextSalaryDate ?? '';
    const days = Math.max(1, daysUntil(nextDate));
    const reserve = Math.max(0, Number(override.dailyBudgetReserve ?? state.profile.dailyBudgetReserve ?? 0));
    const untilDate = nextDate ? new Date(nextDate) : addDays(new Date(), 14);

    const spendableAccounts = sum(state.accounts
      .filter(account => account.type !== 'investment' && account.purpose !== 'cushion' && !/подуш/i.test(account.name || ''))
      .map(account => Number(account.balance || 0)));
    const fallbackSpendable = Math.max(0, Number(analytics.liquid || 0) - Number(analytics.cushion || 0));
    const spendable = Math.max(0, spendableAccounts || fallbackSpendable);

    const obligations = openObligations()
      .filter(item => item.type !== 'expected' && item.status === 'open' && item.dueDate && dateInRange(item.dueDate, new Date(), untilDate));
    const payments = sum(obligations.map(item => Number(item.amount || 0)));
    const protectedAmount = payments + reserve;
    const available = Math.max(0, spendable - protectedAmount);
    const daily = Math.floor(available / days);

    return {
      nextDate,
      days,
      reserve,
      payments,
      obligatory: protectedAmount,
      spendable,
      available,
      daily,
      obligationsCount: obligations.length
    };
  }

  function lifeMapPriorityScore(item) {
    const priority = { high: 3, medium: 2, low: 1 }[item.priority] || 1;
    const budgetPenalty = Number(item.budget || 0) > getFinanceAnalytics().free ? 1 : 0;
    return priority * 10 - budgetPenalty;
  }

  function strategicSummary() {
    const analytics = getFinanceAnalytics();
    const budget = moneyToSalaryModel(analytics);
    const activeClients = state.clientPipeline.filter(item => !['paid','lost'].includes(item.status));
    const clientPotential = sum(activeClients.map(item => Number(item.potential || 0)));
    const probableIncome = sum(activeClients.map(item => Number(item.potential || 0) * Number(item.probability || 0) / 100));
    const activeImpulses = state.impulsePurchases.filter(item => item.status === 'waiting');
    const pendingNotifications = state.appNotifications.filter(item => !item.done && (!item.dueDate || item.dueDate <= localISO(addDays(new Date(), 7))));
    return { analytics, budget, activeClients, clientPotential, probableIncome, activeImpulses, pendingNotifications };
  }

  function strategicModulesMarkup() {
    const { analytics, budget, clientPotential, probableIncome, activeImpulses, pendingNotifications } = strategicSummary();
    const month = monthKey(new Date());
    const incomeTarget = getIncomeTargetForMonth(month);
    const incomeGap = Math.max(0, incomeTarget - analytics.monthIncome);
    const levers = state.incomeLevers.filter(item => item.status !== 'done');
    const leverPotential = sum(levers.map(item => Number(item.amount || 0)));
    const lifeItem = state.lifeMap.filter(item => item.status !== 'done').sort((a,b)=>lifeMapPriorityScore(b)-lifeMapPriorityScore(a))[0];
    const monthReview = state.monthlyReviews.find(item => item.month === month);
    const weekStart = localISO(startOfWeek(new Date()));
    const currentReview = state.weeklyReviews.find(review => review.weekStart === weekStart);
    const focusToday = state.focusItems.filter(item => item.date === todayISO());
    const focusDone = focusToday.filter(item => item.done).length;
    const devHabits = state.habits.filter(habit => /проф|чтен|англ|курс|обуч|проект/i.test(habit.title));
    const devRate = devHabits.length ? Math.round(sum(devHabits.map(habit => habitMonthPercent(habit))) / devHabits.length) : 0;
    const debts = openObligations('debt');
    const payments = openObligations('payment');
    const debtTotal = sum(debts.map(item => Number(item.amount || 0)));
    const requiredMonth = sum(payments.filter(item => item.dueDate && item.dueDate.slice(0,7) === month).map(item => Number(item.amount || 0))) + debtTotal;
    const nextCapitalStep = Math.ceil((analytics.capital + 1) / 50000) * 50000;
    const capitalStepLeft = Math.max(0, nextCapitalStep - analytics.capital);
    return `<section class="section compact-section strategy-modules" id="strategyModules">
      <div class="section-head"><div><h2>Операционный центр</h2><small>Деньги, клиенты, дисциплина и ревизия</small></div><span class="badge">V14.3</span></div>
      <div class="strategy-grid">
        <button class="card strategy-card" type="button" id="openBudgetModule"><span class="strategy-icon">◷</span><small>До зарплаты</small><strong>${money(budget.daily)} / день</strong><p>${budget.days} дн. · резерв ${money(budget.obligatory)}</p></button>
        <button class="card strategy-card" type="button" id="openIncomePlanModule"><span class="strategy-icon">↗</span><small>План дохода</small><strong>${money(incomeGap)}</strong><p>нужно добрать · рычаги ${money(leverPotential)}</p></button>
        <button class="card strategy-card" type="button" id="openImpulseModule"><span class="strategy-icon">⌛</span><small>Антиимпульс</small><strong>${activeImpulses.length}</strong><p>покупок ждут решения</p></button>
        <button class="card strategy-card" type="button" id="openClientsModule"><span class="strategy-icon">▦</span><small>Клиенты</small><strong>${money(Math.round(probableIncome))}</strong><p>вероятно из ${money(clientPotential)}</p></button>
        <button class="card strategy-card" type="button" id="openFocusModule"><span class="strategy-icon">✓</span><small>Фокус дня</small><strong>${focusDone}/${focusToday.length || 3}</strong><p>только ключевые действия</p></button>
        <button class="card strategy-card" type="button" id="openProfessionalModule"><span class="strategy-icon">✦</span><small>Развитие</small><strong>${devRate}%</strong><p>${devHabits.length} привычек роста</p></button>
        <button class="card strategy-card" type="button" id="openLifeFilterModule"><span class="strategy-icon">◇</span><small>Life Map фильтр</small><strong>${lifeItem ? money(lifeItem.budget) : '0 ₽'}</strong><p>${lifeItem ? escapeHtml(lifeItem.title).slice(0,42) : 'желаний пока нет'}</p></button>
        <button class="card strategy-card" type="button" id="openDebtModule"><span class="strategy-icon">!</span><small>Долги и платежи</small><strong>${money(requiredMonth)}</strong><p>обязательства месяца</p></button>
        <button class="card strategy-card" type="button" id="openCapitalModule"><span class="strategy-icon">▰</span><small>Капитал</small><strong>${money(analytics.capital)}</strong><p>до рубежа ${money(capitalStepLeft)}</p></button>
        <button class="card strategy-card" type="button" id="openNotificationsModule"><span class="strategy-icon">•</span><small>Напоминания</small><strong>${pendingNotifications.length}</strong><p>важных сигналов</p></button>
        <button class="card strategy-card" type="button" id="openWeeklyReviewModule"><span class="strategy-icon">↺</span><small>Неделя</small><strong>${currentReview ? 'есть' : 'нет'}</strong><p>разбор недели</p></button>
        <button class="card strategy-card" type="button" id="openMonthlyReviewModule"><span class="strategy-icon">☷</span><small>Месяц</small><strong>${monthReview ? 'есть' : 'нет'}</strong><p>ревизия решений</p></button>
      </div>
    </section>`;
  }

  function bodyTrackerMarkup() {
    const profile = state.workoutProfile || freshState().workoutProfile;
    const logs = state.bodyLogs.slice().sort((a,b)=>(b.date||'').localeCompare(a.date||''));
    const latest = logs[0];
    const currentWeight = Number(latest?.weight || profile.weight || 0);
    const start = Number(profile.startWeight || profile.weight || currentWeight || 0);
    const target = Number(profile.targetWeight || 0);
    const lost = Math.max(0, start - currentWeight);
    const toTarget = target ? Math.max(0, currentWeight - target) : 0;
    const progress = start > target ? Math.max(0, Math.min(100, Math.round((start - currentWeight) / Math.max(1, start - target) * 100))) : 0;
    return `<section class="card body-tracker-card" id="bodyTracker">
      <div class="workout-card-head"><span class="workout-icon">◉</span><div><small>Тело</small><h2>Вес и параметры</h2><p>Без видео-тренировок. Только рост, вес, возраст и история похудения.</p></div><strong>${progress}%</strong></div>
      <div class="workout-card-stats body-stats"><span><b>${Number(profile.height || 0)} см</b><small>рост</small></span><span><b>${Number(profile.age || 0)}</b><small>возраст</small></span><span><b>${currentWeight || 0} кг</b><small>текущий вес</small></span><span><b>${lost.toFixed(1)} кг</b><small>сброшено</small></span></div>
      <div class="premium-progress compact"><i style="width:${progress}%"></i></div>
      <div class="body-note">${target ? `До цели осталось ${toTarget.toFixed(1)} кг` : 'Укажи целевой вес, чтобы видеть прогресс.'}</div>
      <div class="workout-card-actions"><button class="btn primary" type="button" id="openBodyLog">Записать вес</button><button class="btn secondary" type="button" id="openBodyProfile">Параметры</button></div>
      ${logs.length ? `<div class="body-log-mini">${logs.slice(0,4).map(log => `<span><b>${longDateText(log.date)}</b>${log.weight} кг${log.change ? ` · ${log.change > 0 ? '+' : ''}${log.change} кг` : ''}</span>`).join('')}</div>` : ''}
    </section>`;
  }

  function bindStrategicModules() {
    $('#openBudgetModule')?.addEventListener('click', openBudgetModule);
    $('#openIncomePlanModule')?.addEventListener('click', openIncomePlanModule);
    $('#openImpulseModule')?.addEventListener('click', openImpulseModule);
    $('#openClientsModule')?.addEventListener('click', openClientPipelineModule);
    $('#openFocusModule')?.addEventListener('click', openFocusModule);
    $('#openProfessionalModule')?.addEventListener('click', openProfessionalModule);
    $('#openLifeFilterModule')?.addEventListener('click', openLifeFilterModule);
    $('#openDebtModule')?.addEventListener('click', openDebtModule);
    $('#openCapitalModule')?.addEventListener('click', openCapitalModule);
    $('#openNotificationsModule')?.addEventListener('click', openNotificationsModule);
    $('#openWeeklyReviewModule')?.addEventListener('click', openAutoWeeklyReview);
    $('#openMonthlyReviewModule')?.addEventListener('click', openMonthlyReviewModule);
    $('#openBodyLog')?.addEventListener('click', openBodyLogModal);
    $('#openBodyProfile')?.addEventListener('click', openBodyProfileModal);
  }

  function openBudgetModule() {
    const model = moneyToSalaryModel();
    openModal('Деньги до зарплаты', `
      <div class="settings-help-card payday-summary-card"><b id="paydayDaily">${money(model.daily)} в день</b><p>Формула простая: деньги на обычных счетах минус платежи до зарплаты минус сумма, которую нельзя трогать. Подушка в расчёт не входит, потому что подушка - это не кошелёк для капучино.</p></div>
      <div class="form-grid"><div class="field"><label>Следующая зарплата</label><input name="nextSalaryDate" type="date" value="${state.profile.nextSalaryDate || localISO(addDays(new Date(), 14))}"></div><div class="field"><label>Не трогать до зарплаты, ₽</label><input name="dailyBudgetReserve" type="number" min="0" value="${Number(state.profile.dailyBudgetReserve || 0)}" placeholder="Например, 25000"></div></div>
      <div class="settings-help-card subtle"><b>Как заполнять</b><p>В поле «Не трогать» укажи сумму, которую хочешь оставить на счёте до зарплаты. Обязательные платежи приложение берёт из раздела «Платежи» автоматически.</p></div>
      <div class="project-metrics two-cols payday-metrics">
        <div><small>Обычные счета</small><strong id="paydaySpendable">${money(model.spendable)}</strong></div>
        <div><small>Дней</small><strong id="paydayDays">${model.days}</strong></div>
        <div><small>Платежи до зарплаты</small><strong id="paydayPayments">${money(model.payments)}</strong></div>
        <div><small>Не трогать</small><strong id="paydayReserve">${money(model.reserve)}</strong></div>
        <div><small>Можно потратить</small><strong id="paydayAvailable">${money(model.available)}</strong></div>
        <div><small>Лимит в день</small><strong id="paydayLimit">${money(model.daily)}</strong></div>
      </div>
    `, form => { const data = Object.fromEntries(new FormData(form)); state.profile.nextSalaryDate = data.nextSalaryDate || ''; state.profile.dailyBudgetReserve = Number(data.dailyBudgetReserve || 0); return true; });

    const updatePaydayPreview = () => {
      const nextSalaryDate = modalBody.querySelector('[name="nextSalaryDate"]')?.value || '';
      const dailyBudgetReserve = Number(modalBody.querySelector('[name="dailyBudgetReserve"]')?.value || 0);
      const fresh = moneyToSalaryModel(getFinanceAnalytics(), { nextSalaryDate, dailyBudgetReserve });
      modalBody.querySelector('#paydayDaily').textContent = `${money(fresh.daily)} в день`;
      modalBody.querySelector('#paydaySpendable').textContent = money(fresh.spendable);
      modalBody.querySelector('#paydayDays').textContent = String(fresh.days);
      modalBody.querySelector('#paydayPayments').textContent = money(fresh.payments);
      modalBody.querySelector('#paydayReserve').textContent = money(fresh.reserve);
      modalBody.querySelector('#paydayAvailable').textContent = money(fresh.available);
      modalBody.querySelector('#paydayLimit').textContent = money(fresh.daily);
    };
    ['nextSalaryDate', 'dailyBudgetReserve'].forEach(name => modalBody.querySelector(`[name="${name}"]`)?.addEventListener('input', updatePaydayPreview));
  }

  function openIncomePlanModule() {
    const analytics = getFinanceAnalytics();
    const target = getIncomeTargetForMonth();
    const gap = Math.max(0, target - analytics.monthIncome);
    const items = state.incomeLevers.filter(item => item.status !== 'done');
    openModal('План дохода', `
      <div class="settings-help-card"><b>Нужно добрать: ${money(gap)}</b><p>Цель не должна жить в голове. Она должна быть разложена на рычаги: клиент, настройка, допродажа, проект.</p></div>
      <div class="utility-list">${items.length ? items.map(item => `<div class="utility-row"><div><b>${escapeHtml(item.title)}</b><small>${money(item.amount)} · ${escapeHtml(item.nextAction || 'следующий шаг не указан')}</small></div><button class="mini-action danger delete-income-lever" type="button" data-id="${item.id}">Удалить</button></div>`).join('') : empty('Добавьте первый источник добора дохода.')}</div>
      <div class="field"><label>Что принесёт деньги</label><input name="title" placeholder="Например, 1 клиент на ведение"></div><div class="form-grid"><div class="field"><label>Сумма, ₽</label><input name="amount" type="number" min="0"></div><div class="field"><label>Статус</label><select name="status"><option value="planned">План</option><option value="in_progress">В работе</option><option value="done">Сделано</option></select></div></div><div class="field"><label>Следующий шаг</label><input name="nextAction" placeholder="Что сделать конкретно"></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); if (!String(data.title||'').trim()) return true; state.incomeLevers.push({ id: uid(), title: data.title.trim(), amount: Number(data.amount||0), status: data.status || 'planned', nextAction: data.nextAction || '', createdAt: new Date().toISOString() }); return true; }, { submitText:'Добавить' });
    $$('.delete-income-lever', modalBody).forEach(btn => btn.addEventListener('click', () => { state.incomeLevers = state.incomeLevers.filter(item => item.id !== btn.dataset.id); saveState(); closeModal(); render(); openIncomePlanModule(); }));
  }

  function openImpulseModule() {
    const items = state.impulsePurchases.slice().sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||''));
    const statusText = { waiting:'Ожидает', approved:'Куплено', canceled:'Отменено', postponed:'Перенесено' };
    openModal('Покупка подождёт', `
      <div class="settings-help-card"><b>Антиимпульс</b><p>Сначала записал, потом подождал, потом решил. Удивительно, но так капитал выживает.</p></div>
      <div class="utility-list">${items.length ? items.map(item => `<div class="utility-row"><div><b>${escapeHtml(item.title)} · ${money(item.amount)}</b><small>${statusText[item.status] || item.status} · ожидание ${item.waitDays} дн. · ${escapeHtml(item.reason || 'без причины')}</small></div><div><button class="mini-action mark-impulse" data-status="approved" data-id="${item.id}" type="button">Купить</button><button class="mini-action danger mark-impulse" data-status="canceled" data-id="${item.id}" type="button">Отмена</button></div></div>`).join('') : empty('Импульсивных покупок нет. Редкое проявление цивилизации.')}</div>
      <div class="field"><label>Что хочешь купить</label><input name="title" placeholder="Например, новый гаджет"></div><div class="form-grid"><div class="field"><label>Цена, ₽</label><input name="amount" type="number" min="0"></div><div class="field"><label>Охлаждение</label><select name="waitDays"><option value="1">24 часа</option><option value="3" selected>3 дня</option><option value="7">7 дней</option></select></div></div><div class="field"><label>Зачем хочу</label><input name="reason" placeholder="Работа, здоровье, комфорт или понты"></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); if (!String(data.title||'').trim()) return true; state.impulsePurchases.push({ id: uid(), title: data.title.trim(), amount: Number(data.amount||0), reason: data.reason || '', category: 'other', waitDays: Number(data.waitDays||3), status: 'waiting', createdAt: new Date().toISOString(), decidedAt:'' }); return true; }, { submitText:'Добавить' });
    $$('.mark-impulse', modalBody).forEach(btn => btn.addEventListener('click', () => { const item = state.impulsePurchases.find(x=>x.id===btn.dataset.id); if (item) { item.status = btn.dataset.status; item.decidedAt = new Date().toISOString(); saveState(); closeModal(); render(); openImpulseModule(); } }));
  }

  function openClientPipelineModule() {
    const items = state.clientPipeline.slice().sort((a,b)=>Number(b.potential||0)-Number(a.potential||0));
    const labels = { lead:'Лид', call:'Созвон', proposal:'КП', thinking:'Думает', paid:'Оплатил', lost:'Отказ', retainer:'На ведении' };
    openModal('Клиентская воронка', `
      <div class="settings-help-card"><b>Потенциал: ${money(sum(items.map(i=>Number(i.potential||0))))}</b><p>Следующее действие важнее красивой CRM. Клиент без следующего шага превращается в цифровую пыль.</p></div>
      <div class="utility-list">${items.length ? items.map(item => `<div class="utility-row"><div><b>${escapeHtml(item.name)} · ${money(item.potential)}</b><small>${labels[item.status] || item.status} · вероятность ${item.probability}% · ${escapeHtml(item.nextAction || 'нет следующего шага')}</small></div><button class="mini-action danger delete-client" data-id="${item.id}" type="button">Удалить</button></div>`).join('') : empty('Лидов пока нет.')}</div>
      <div class="field"><label>Клиент / ниша</label><input name="name" placeholder="Автосервис, мебель, врач"></div><div class="form-grid"><div class="field"><label>Потенциал, ₽/мес</label><input name="potential" type="number" min="0"></div><div class="field"><label>Вероятность, %</label><input name="probability" type="number" min="0" max="100" value="30"></div></div><div class="form-grid"><div class="field"><label>Статус</label><select name="status"><option value="lead">Лид</option><option value="call">Созвон</option><option value="proposal">КП</option><option value="thinking">Думает</option><option value="paid">Оплатил</option><option value="retainer">На ведении</option><option value="lost">Отказ</option></select></div><div class="field"><label>Дата шага</label><input name="nextDate" type="date" value="${todayISO()}"></div></div><div class="field"><label>Следующий шаг</label><input name="nextAction" placeholder="Написать, созвониться, отправить КП"></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); if (!String(data.name||'').trim()) return true; state.clientPipeline.push({ id: uid(), name: data.name.trim(), status: data.status || 'lead', potential: Number(data.potential||0), probability: Number(data.probability||30), nextAction: data.nextAction || '', nextDate: data.nextDate || '', notes:'', createdAt: new Date().toISOString() }); return true; }, { submitText:'Добавить' });
    $$('.delete-client', modalBody).forEach(btn => btn.addEventListener('click', () => { state.clientPipeline = state.clientPipeline.filter(item=>item.id!==btn.dataset.id); saveState(); closeModal(); render(); openClientPipelineModule(); }));
  }

  function openFocusModule() {
    const items = state.focusItems.filter(item => item.date === todayISO());
    openModal('Фокус дня', `
      <div class="settings-help-card"><b>Только 3 действия</b><p>Если задач больше двадцати, это не план, а коллекция поводов себя ненавидеть. Тут оставляем главное.</p></div>
      <div class="utility-list">${items.length ? items.map(item => `<label class="utility-row"><div><b>${escapeHtml(item.title)}</b><small>${item.priority === 'high' ? 'высокий приоритет' : 'обычный приоритет'}</small></div><input class="focus-toggle" type="checkbox" data-id="${item.id}" ${item.done ? 'checked' : ''}></label>`).join('') : empty('Фокус дня не задан.')}</div>
      <div class="field"><label>Ключевое действие</label><input name="title" placeholder="Что сегодня реально двигает жизнь вперёд"></div><div class="field"><label>Приоритет</label><select name="priority"><option value="high">Высокий</option><option value="medium">Средний</option></select></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); if (!String(data.title||'').trim()) return true; state.focusItems.push({ id: uid(), date: todayISO(), title: data.title.trim(), priority: data.priority || 'medium', done:false, createdAt: new Date().toISOString() }); return true; }, { submitText:'Добавить' });
    $$('.focus-toggle', modalBody).forEach(input => input.addEventListener('change', () => { const item = state.focusItems.find(x=>x.id===input.dataset.id); if (item) { item.done = input.checked; saveState(); } }));
  }

  function openProfessionalModule() {
    const habits = state.habits.filter(habit => /проф|чтен|англ|курс|обуч|проект/i.test(habit.title));
    openModal('Профессиональное развитие', `
      <div class="settings-help-card"><b>${habits.length} привычек роста</b><p>Маркетолог растёт не от мотивационных цитат, а от системного повторения: курс, кейсы, чтение, практика.</p></div>
      <div class="utility-list">${habits.length ? habits.map(habit => `<div class="utility-row"><div><b>${escapeHtml(habit.title)}</b><small>${habitMonthPercent(habit)}% за месяц · серия ${habitStreak(habit)} дн.</small></div><button class="mini-action" type="button" data-dev-task="${escapeHtml(habit.title)}">Задача</button></div>`).join('') : empty('Добавь привычку развития: чтение, курс, английский, кейсы.')}</div>
    `, null, { hideActions:true });
    $$('[data-dev-task]', modalBody).forEach(btn => btn.addEventListener('click', () => { state.tasks.push({ id: uid(), title: `Сделать: ${btn.dataset.devTask}`, projectId:'', project:'Профессиональное развитие', priority:'medium', due:todayISO(), dueTime:'', status:'todo', notes:'Автозадача из блока развития', repeat:'none', reminder:'none', createdAt:new Date().toISOString(), completedAt:null }); saveState(); closeModal(); render(); toast('Задача добавлена'); }));
  }

  function openLifeFilterModule() {
    const analytics = getFinanceAnalytics();
    const items = state.lifeMap.filter(item => item.status !== 'done').sort((a,b)=>lifeMapPriorityScore(b)-lifeMapPriorityScore(a)).slice(0,6);
    openModal('Life Map фильтр', `
      <div class="settings-help-card"><b>Фильтр реальности</b><p>Желание нормально только тогда, когда у него есть бюджет, причина и следующий шаг. Иначе это просто красивая дырка в кошельке.</p></div>
      <div class="utility-list">${items.length ? items.map(item => `<div class="utility-row"><div><b>${escapeHtml(item.title)} · ${money(item.budget)}</b><small>${Number(item.budget||0) <= analytics.freeBalance ? 'можно без удара по свободным деньгам' : 'пока рано: сначала капитал/подушка'} · шаг: ${escapeHtml(item.nextStep || 'не указан')}</small></div><button class="mini-action" type="button" data-go-life="1">Life</button></div>`).join('') : empty('В Life Map пока нет активных желаний.')}</div>
    `, null, { hideActions:true });
    $('[data-go-life]')?.addEventListener('click', () => { closeModal(); switchScreen('life'); });
  }

  function openDebtModule() {
    const items = openObligations().filter(item => ['debt','payment'].includes(item.type));
    openModal('Долги и обязательства', `
      <div class="settings-help-card"><b>${money(sum(items.map(i=>Number(i.amount||0))))}</b><p>Деньги, которые уже обещаны банкам и обязательствам, не являются свободными. Жаль, конечно. Но математика бесчеловечна.</p></div>
      <div class="utility-list">${items.length ? items.map(item => `<div class="utility-row"><div><b>${escapeHtml(item.title)} · ${money(item.amount)}</b><small>${obligationTypeText(item.type)} · срок ${longDateText(item.dueDate)} · ${item.status}</small></div><button class="mini-action edit-obligation-inline" data-id="${item.id}" type="button">Изм.</button></div>`).join('') : empty('Долгов и платежей нет.')}</div>
      <button class="btn primary full" type="button" id="addDebtFromModule">Добавить обязательство</button>
    `, null, { hideActions:true });
    $('#addDebtFromModule')?.addEventListener('click', () => { closeModal(); openObligationModal(); });
    $$('.edit-obligation-inline', modalBody).forEach(btn => btn.addEventListener('click', () => { const item = state.obligations.find(x=>x.id===btn.dataset.id); closeModal(); openObligationModal(item); }));
  }

  function openCapitalModule() {
    const analytics = getFinanceAnalytics();
    openModal('Капитал', `
      <div class="project-metrics two-cols"><div><small>Общий капитал</small><strong>${money(analytics.capital)}</strong></div><div><small>Подушка</small><strong>${money(analytics.cushion)}</strong></div><div><small>Свободные деньги</small><strong>${money(analytics.free)}</strong></div><div><small>Долги</small><strong>${money(analytics.debt)}</strong></div></div>
      <div class="settings-help-card"><b>Следующий рубеж: ${money(Math.ceil((analytics.capital + 1) / 50000) * 50000)}</b><p>Большая цель далеко. Ближайший рубеж ближе, поэтому мозг не делает вид, что умер.</p></div>
    `, null, { hideActions:true });
  }

  function openNotificationsModule() {
    const items = state.appNotifications.slice().sort((a,b)=>(a.dueDate||'').localeCompare(b.dueDate||''));
    openModal('Внутренние напоминания', `
      <div class="utility-list">${items.length ? items.map(item => `<label class="utility-row"><div><b>${escapeHtml(item.title)}</b><small>${longDateText(item.dueDate)}</small></div><input class="notify-toggle" type="checkbox" data-id="${item.id}" ${item.done ? 'checked' : ''}></label>`).join('') : empty('Напоминаний нет.')}</div>
      <div class="field"><label>Напоминание</label><input name="title" placeholder="Оплатить кредит, проверить бюджет"></div><div class="field"><label>Дата</label><input name="dueDate" type="date" value="${todayISO()}"></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); if (!String(data.title||'').trim()) return true; state.appNotifications.push({ id: uid(), title: data.title.trim(), dueDate: data.dueDate || todayISO(), done:false, createdAt:new Date().toISOString() }); return true; }, { submitText:'Добавить' });
    $$('.notify-toggle', modalBody).forEach(input => input.addEventListener('change', () => { const item = state.appNotifications.find(x=>x.id===input.dataset.id); if (item) { item.done = input.checked; saveState(); } }));
  }

  function openMonthlyReviewModule() {
    const analytics = getFinanceAnalytics();
    const month = monthKey(new Date());
    const item = state.monthlyReviews.find(x=>x.month===month);
    openModal('Месячная ревизия', `
      <div class="settings-help-card"><b>${month}</b><p>Раз в месяц отвечаешь, что принесло деньги, что сожрало деньги и что повторять. Без этого жизнь превращается в автоповтор глупостей.</p></div>
      <div class="form-grid"><div class="field"><label>Месяц</label><input name="month" type="month" value="${item?.month || month}"></div><div class="field"><label>Отложил, ₽</label><input name="saved" type="number" value="${item?.saved ?? Math.max(0, analytics.monthIncome - analytics.monthExpense)}"></div></div>
      <div class="form-grid"><div class="field"><label>Доход, ₽</label><input name="income" type="number" value="${item?.income ?? analytics.monthIncome}"></div><div class="field"><label>Расход, ₽</label><input name="expense" type="number" value="${item?.expense ?? analytics.monthExpense}"></div></div>
      <div class="field"><label>Что сработало</label><textarea name="repeat">${escapeHtml(item?.repeat || '')}</textarea></div><div class="field"><label>Что прекратить</label><textarea name="stop">${escapeHtml(item?.stop || '')}</textarea></div><div class="field"><label>Фокус следующего месяца</label><textarea name="nextFocus">${escapeHtml(item?.nextFocus || '')}</textarea></div><div class="field"><label>Главный вывод</label><textarea name="lesson">${escapeHtml(item?.lesson || '')}</textarea></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); const existing = state.monthlyReviews.find(x=>x.month===data.month); const payload = { id: existing?.id || item?.id || uid(), month: data.month || month, income:Number(data.income||0), expense:Number(data.expense||0), saved:Number(data.saved||0), repeat:data.repeat||'', stop:data.stop||'', nextFocus:data.nextFocus||'', lesson:data.lesson||'', createdAt: existing?.createdAt || new Date().toISOString() }; if (existing) Object.assign(existing, payload); else state.monthlyReviews.push(payload); return true; });
  }

  function openBodyProfileModal() {
    const profile = state.workoutProfile || freshState().workoutProfile;
    openModal('Параметры тела', `
      <div class="form-grid"><div class="field"><label>Рост, см</label><input name="height" type="number" min="100" value="${profile.height || 177}"></div><div class="field"><label>Возраст</label><input name="age" type="number" min="1" value="${profile.age || 28}"></div></div>
      <div class="field"><label>Текущий вес, кг</label><input id="aosCurrentBodyWeight" type="text" readonly placeholder="Нет измерений" value="${String(state.bodyLogs.slice().sort((a,b)=>b.date.localeCompare(a.date))[0]?.weight || '').replace('.',',')}"></div>
      <div class="form-grid"><div class="field"><label>Стартовый вес, кг</label><input name="startWeight" type="number" min="30" step="0.1" value="${profile.startWeight || profile.weight || 89}"></div><div class="field"><label>Целевой вес, кг</label><input name="targetWeight" type="number" min="30" step="0.1" value="${profile.targetWeight || 82}"></div></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); state.workoutProfile = { ...(state.workoutProfile || {}), height:Number(data.height||0), age:Number(data.age||0), startWeight:Number(data.startWeight||0), targetWeight:Number(data.targetWeight||0), weight: Number(state.workoutProfile?.weight || data.startWeight || 0), goal:'weight_loss', days:0, level:'none', equipment:'none', savedAt:new Date().toISOString() }; return true; });
  }

  function openBodyLogModal() {
    const latest = state.bodyLogs.slice().sort((a,b)=>(b.date||'').localeCompare(a.date||''))[0];
    const profile = state.workoutProfile || freshState().workoutProfile;
    const previousWeight = Number(latest?.weight || profile.weight || profile.startWeight || 0);
    openModal('Записать вес', `
      ${previousWeight > 0 ? `<p class="ios-tool-note">Предыдущий вес <strong>${previousWeight} кг</strong></p>` : ''}
      <label class="field">Вес, кг<input name="weight" type="number" inputmode="decimal" min="30" step="0.1" required value="${previousWeight || ''}"></label><label class="field">Дата<input name="date" type="date" value="${todayISO()}" required></label><div class="field"><label>Комментарий</label><input name="notes" placeholder="Самочувствие, питание, тренировка"></div>
    `, form => { const data = Object.fromEntries(new FormData(form)); const weight = Number(data.weight||0); if (weight <= 0) return false; const prev = state.bodyLogs.filter(log => log.date < (data.date || todayISO())).sort((a,b)=>(b.date||'').localeCompare(a.date||''))[0]; const base = Number(prev?.weight || state.workoutProfile?.startWeight || weight); state.bodyLogs.push({ id: uid(), date: data.date || todayISO(), weight, change: Number((weight - base).toFixed(1)), notes:data.notes || '', createdAt:new Date().toISOString() }); state.workoutProfile.weight = weight; if (!state.workoutProfile.startWeight) state.workoutProfile.startWeight = weight; return true; }, { dialogClass: 'ios-finance-tool-dialog' });
  }

  function bindHabitDragAndDrop() {
    let draggedId = null;
    $$('.habit-card').forEach(card => {
      card.addEventListener('dragstart', () => { draggedId = card.dataset.habitId; card.classList.add('dragging'); });
      card.addEventListener('dragend', () => { draggedId = null; card.classList.remove('dragging'); });
      card.addEventListener('dragover', event => { if (draggedId) event.preventDefault(); });
      card.addEventListener('drop', event => { if (!draggedId) return; event.preventDefault(); const targetId = card.dataset.habitId; if (targetId === draggedId) return; const ids = state.habits.map(item => item.id).filter(id => id !== draggedId); ids.splice(ids.indexOf(targetId), 0, draggedId); state.habits.forEach(item => { item.order = ids.indexOf(item.id); }); saveState(); render(); });
    });
  }

  function reservePanel(analytics) {
    const target = Number(state.profile.cushionTarget);
    const percent = target > 0 ? Math.round(analytics.cushion / target * 100) : 0;
    return `<section class="ios-panel ios-highlight">
      <h2 class="ios-heading-icon">${headingIcon('shield', 'Финансовая безопасность')}</h2>
      <div class="ios-budget-value"><strong>${dashboardMoney.format(analytics.cushion)} ₽</strong><small>${target > 0 ? ' / ' + dashboardMoney.format(target) + ' ₽' : ' · ориентир не задан'}</small></div>
      ${target > 0 ? `<progress class="ios-progress" value="${Math.min(100, Math.max(0, percent))}" max="100" aria-label="Прогресс финансовой подушки"></progress><small>Ориентир подушки · ${percent}%</small>` : ''}
    </section>`;
  }

  function goalsNavigation() {
    return `<div class="ios-segments" aria-label="Категория целей">${[['goals','Цели'],['wish','Желания'],['dream','Мечты']].map(([key, label]) => `<button type="button" data-goal-view="${key}" aria-pressed="${key === goalView}">${label}</button>`).join('')}</div>`;
  }

  function bindGoalsNavigation() {
    $$('[data-goal-view]').forEach(button => button.addEventListener('click', () => { goalView = button.dataset.goalView; renderGrowth(); }));
  }

  function goalCollectionItem(item, icon) {
    const id = escapeHtml(item.id);
    return `<article class="ios-goal-row">
      <div class="ios-goal-head"><span class="ios-icon-tile">${uiIcon(icon)}</span><h3>${escapeHtml(item.title)}</h3></div>
      <div class="ios-goal-amount"><strong>${item.budget > 0 ? money(item.budget) : 'Бюджет не задан'}</strong><small>${lifeStatusText(item.status)}</small></div>
      ${item.deadline ? `<p>До ${longDateText(item.deadline)}</p>` : ''}
      ${item.nextStep ? `<p>${escapeHtml(item.nextStep)}</p>` : ''}
      <div class="ios-goal-actions">
        <button type="button" class="edit-life" data-id="${id}">Изменить</button>
        <button type="button" class="mark-life-done" data-id="${id}">Выполнено</button>
        <button type="button" class="delete-life" data-id="${id}">Удалить</button>
      </div>
    </article>`;
  }

  function renderGoalCollection() {
    const isWish = goalView === 'wish';
    const items = state.lifeMap.filter(item => item.status !== 'done' && (isWish ? ['wish','travel'].includes(item.type) : ['dream','goal'].includes(item.type)));
    const label = isWish ? 'Желания' : 'Мечты';
    app.innerHTML = `${goalsNavigation()}
      <section class="ios-panel">
        <div class="ios-panel-heading"><h2 class="ios-heading-icon">${headingIcon(isWish ? 'bag' : 'spark', label)}</h2><button type="button" class="link-btn" id="iosAddLifeItem">+ Добавить</button></div>
        <div class="ios-goal-list">${items.length ? items.map(item => goalCollectionItem(item, isWish ? 'bag' : 'spark')).join('') : `<p class="home-empty">${isWish ? 'Здесь будут желания из карты жизни.' : 'Здесь будут мечты из карты жизни.'}</p>`}</div>
      </section>
      <button class="ios-shortcut" type="button" data-go="life">${uiIcon('layers')}<span>Карта жизни</span>${uiIcon('arrow')}</button>`;
    bindCommon();
    bindGoalsNavigation();
    bindLifeMapActions();
    $('#iosAddLifeItem').addEventListener('click', () => openLifeModal(null, isWish ? 'wish' : 'dream'));
  }

  function renderAssistantOverview() {
    const analytics = getFinanceAnalytics();
    const today = todayISO();
    const debts = openObligations('debt').filter(item => item.dueDate && item.dueDate <= today);
    const recent = window.SENYAAVAI?.getActivity() || [];
    app.innerHTML = `
      <div class="ios-ai-label">${uiIcon('spark')}<span>Твой управляющий в GPT</span></div>
      ${reservePanel(analytics)}
      ${debts.length ? `<section class="ios-panel ios-warning"><h2 class="ios-heading-icon">${headingIcon('warning', 'Требует внимания')}</h2>
        <p>Есть долги со сроком сегодня или раньше (${debts.length}).</p>
        <button type="button" class="link-btn" id="iosAssistantDebts">Кредиты и обязательства</button>
      </section>` : ''}
      <section class="ios-panel"><div class="ios-panel-heading"><h2>Источники данных</h2></div>
        <p>Google Таблицы: финансы и план. Подключение и статус доступны по иконке таблицы в шапке.</p>
        <button type="button" class="ios-shortcut ios-inset" id="iosAssistantExport">${uiIcon('note')}<span><b>Подготовить отчёт для GPT</b><small>Финансы, цели, задачи и заметки</small></span>${uiIcon('arrow')}</button>
      </section>
      <section class="ios-panel ios-highlight"><h2 class="ios-heading-icon">${headingIcon('spark', 'Что анализировать в GPT')}</h2><p>Финансы, задачи и цели доступны в отчёте из приложения. Для анализа используй актуальную выгрузку.</p></section>
      <section class="ios-panel"><div class="ios-panel-heading"><h2 class="ios-heading-icon">${headingIcon('history', 'История действий')}</h2><button type="button" class="link-btn" id="iosAssistantHistory">Все</button></div>
        <ul class="ios-event-list">${recent.length ? recent.slice(0, 3).map(item => `<li><span>${uiIcon('check')}</span><strong>${escapeHtml(item.title)}</strong><small>${item.at && Number.isFinite(Date.parse(item.at)) ? new Intl.DateTimeFormat('ru-RU', {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(item.at)) : ''}</small></li>`).join('') : '<li>Сохранённых действий пока нет.</li>'}</ul>
      </section>
      <a class="ios-shortcut ios-cta" href="${escapeHtml(managerUrl() || 'https://chatgpt.com/')}" target="_blank" rel="noopener noreferrer">${uiIcon('spark')}<span>${managerUrl() ? 'Открыть управляющего в GPT' : 'Открыть ChatGPT'}</span>${uiIcon('external')}</a>
      <button class="ios-shortcut" type="button" id="iosManagerSettings">${uiIcon('external')}<span>Ссылка управляющего в GPT</span></button>`;
    $('#iosManagerSettings').addEventListener('click', openManagerSettings);
    $('#iosAssistantDebts')?.addEventListener('click', () => { financeTab = 'obligations'; switchScreen('finance'); });
    $('#iosAssistantExport').addEventListener('click', exportChatGPTData);
    $('#iosAssistantHistory').addEventListener('click', () => window.SENYAAVAI?.open('activity'));
    refreshSyncStatus();
  }

  function managerUrl(value = state.profile.managerGptUrl) {
    try {
      const url = new URL(value);
      return url.origin === 'https://chatgpt.com' && /^\/(?:g\/|c\/|gg\/)/.test(url.pathname) ? url.href : '';
    } catch { return ''; }
  }

  function openManagerSettings() {
    openModal('Управляющий в GPT', `<label class="field">Ссылка на GPT или чат<input name="managerUrl" type="url" value="${escapeHtml(managerUrl())}" placeholder="https://chatgpt.com/g/…"></label><p id="managerUrlError" role="alert"></p>`, form => {
      const value = form.elements.managerUrl.value.trim();
      if (value && !managerUrl(value)) {
        $('#managerUrlError').textContent = 'Укажи ссылку на GPT или чат на chatgpt.com.';
        return false;
      }
      state.profile.managerGptUrl = value;
      return true;
    });
  }

  function refreshSyncStatus() {
    const details = window.AlexanderSheetsStatus?.();
    const trigger = $('#aosSheetTrigger');
    const good = details?.current && !details.offline && !details.error && !details.busy;
    const waiting = details?.busy || details?.pending || (details?.connected && !details.offline);
    trigger.dataset.syncState = good ? 'success' : details?.error ? 'error' : waiting ? 'pending' : 'error';
    const label = details?.offline ? 'Нет сети' : good ? 'Данные подтверждены' : details?.error ? 'Проверь подключение' : waiting ? 'Ожидание подтверждения' : 'Отключено';
    trigger.setAttribute('aria-label','Синхронизация Google: ' + label);
  }

  window.addEventListener('aos:sheets-status', refreshSyncStatus);
  window.addEventListener('aos-finance-changed', refreshSyncStatus);
  document.addEventListener('visibilitychange', refreshSyncStatus);

  function renderGrowth() {
    const progress = goalView === 'progress';
    $('#screenTitle').textContent = progress ? 'Развитие' : 'Цели';
    if (!progress && goalView !== 'goals') { renderGoalCollection(); return; }
    const analytics = getFinanceAnalytics();
    const activeGoals = state.goals.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (!progress) {
      app.innerHTML = `${goalsNavigation()}${reservePanel(analytics)}
        <section class="section compact-section" id="goalDynamics">
          <div class="section-head"><h2>Цели</h2><button class="link-btn" type="button" id="addGoal">Добавить</button></div>
          <div class="ios-goal-list">${activeGoals.length ? activeGoals.map(goalItem).join('') : '<p class="home-overview-card home-empty">Пока нет целей. Нажми «Добавить», чтобы задать ориентир.</p>'}</div>
        </section>`;
      bindGoalsNavigation();
      bindCommon();
      $('#addGoal').addEventListener('click', () => openGoalModal());
      return;
    }
    const months = growthRange === 'year' ? 12 : growthRange === 'week' ? 3 : 6;
    const moneySeries = monthlyMoneySeries(months);
    const currentTasks = taskWeekStats(new Date(), true);
    const previousTasks = taskWeekStats(addDays(new Date(), -7), true);
    const currentHabits = habitWeekStats(new Date(), true);
    const previousHabits = habitWeekStats(addDays(new Date(), -7), true);
    const weekStartDate = startOfWeek(new Date());
    const weekEndDate = endOfWeek(new Date());
    const workoutLogsThisWeek = state.workoutLogs.filter(log => dateInRange(log.date, weekStartDate, weekEndDate));
    const reviews = state.weeklyReviews.slice().sort((a,b)=>(b.weekStart||'').localeCompare(a.weekStart||''));
    const currentReview = reviews.find(review => review.weekStart === localISO(weekStartDate));
    const projectRate = state.projects.length ? Math.round(state.projects.filter(project => ['active','growth'].includes(project.status)).length / state.projects.length * 100) : 0;
    const goalRate = activeGoals.length ? Math.round(sum(activeGoals.map(goal => Math.min(100, goalCurrent(goal) / Math.max(1, goal.target) * 100))) / activeGoals.length) : 0;
    const capitalRate = Math.max(0, Math.min(100, Math.round(analytics.capital / Math.max(1, Number(state.profile.capitalTarget || 1)) * 100)));
    const score = overallScore();
    const bestStreak = state.habits.length ? Math.max(...state.habits.map(habitStreak)) : 0;
    const weekDays = getWeekDays();
    const today = todayISO();
    const overallDays = weekDays.map(day => {
      const scheduled = state.habits.filter(habit => (habit.schedule || []).includes(day.date.getDay()));
      const completed = scheduled.filter(habit => habit.logs?.[day.iso]).length;
      return { ...day, planned: scheduled.length, completed, done: scheduled.length > 0 && completed === scheduled.length, partial: completed > 0 && completed < scheduled.length };
    });

    app.innerHTML = `
      <section class="ios-topic-section" aria-label="Прогресс и привычки">
      <section class="tabs progress-period-tabs premium-period-tabs">
        ${[['week','Неделя'],['month','Месяц'],['year','Год']].map(([key,label]) => `<button class="tab ${growthRange === key ? 'active' : ''}" type="button" data-growth-range="${key}">${label}</button>`).join('')}
      </section>

      <section class="card progress-command-card">
        <div class="progress-command-head"><div><small>Общий прогресс</small><h2>${numberText(score)} <span>/ 100</span></h2></div><strong>${score}%</strong></div>
        <div class="premium-progress hero-progress"><i style="width:${score}%"></i><b style="left:${Math.max(8, Math.min(92, score))}%">⚡ ${score}</b></div>
        <p>${score >= 80 ? 'Сильный темп. Сохраняй ритм.' : score >= 55 ? 'Хорошая база. Усиль одну ключевую сферу.' : 'Сфокусируйся на задачах, привычках и финансовой подушке.'}</p>
      </section>

      <section class="progress-kpi-grid">
        <button class="card progress-kpi-card" type="button" id="jumpGoals"><span>◎</span><small>Цели</small><strong>${goalRate}%</strong><em>${activeGoals.length} активных</em></button>
        <button class="card progress-kpi-card" type="button" data-go="finance"><span>₽</span><small>Капитал</small><strong>${capitalRate}%</strong><em>${money(analytics.capital)}</em></button>
        <button class="card progress-kpi-card" type="button" id="jumpHabits"><span>✓</span><small>Привычки</small><strong>${currentHabits.rate}%</strong><em>${currentHabits.rate >= previousHabits.rate ? 'ритм растёт' : 'ниже прошлой недели'}</em></button>
        <button class="card progress-kpi-card" type="button" data-go="projects"><span>▣</span><small>Проекты</small><strong>${projectRate}%</strong><em>${state.projects.filter(project => ['active','growth'].includes(project.status)).length} в работе</em></button>
      </section>

      <section class="card progress-streak-card">
        <div class="progress-streak-head"><div class="streak-flame">🔥</div><div><small>Лучшая серия</small><h2>${bestStreak} <span>дн.</span></h2></div><div class="streak-footprint">◉</div></div>
        <div class="progress-week-orbs">${overallDays.map(day => `<div class="progress-day ${day.done ? 'done' : day.partial ? 'partial' : ''} ${day.iso === today ? 'today' : ''}"><span>${day.done ? '✓' : day.partial ? day.completed : ''}</span><small>${day.label}</small></div>`).join('')}</div>
        <div class="progress-streak-footer"><div><small>Привычки недели</small><strong>${currentHabits.completed} / ${currentHabits.planned}</strong></div><b>${currentHabits.rate}%</b></div>
        <div class="premium-progress"><i style="width:${currentHabits.rate}%"></i></div>
      </section>

      <section class="section compact-section" id="habitDynamics">
        <div class="section-head"><h2>Привычки</h2><button class="link-btn" type="button" id="addHabit">Добавить</button></div>
        <div class="list premium-habit-list">${state.habits.length ? state.habits.map(habitItem).join('') : empty('Добавьте полезную привычку.')}</div>
      </section>

      ${strategicModulesMarkup()}

      ${bodyTrackerMarkup()}

      <section class="section compact-section weekly-review-section">
        <div class="section-head"><h2>Недельный разбор</h2><button class="link-btn" type="button" id="${currentReview ? 'editCurrentReview' : 'createAutoReview'}">${currentReview ? 'Изменить' : 'Создать'}</button></div>
        <div class="list">${currentReview ? reviewItem(currentReview) : `<div class="card auto-review-card"><div><b>Черновик из задач, финансов и проектов</b><p>Приложение заполнит цифры. Тебе останется добавить личный вывод.</p></div><button class="btn primary" type="button" id="createAutoReviewCard">Создать разбор</button></div>`}</div>
        ${reviews.length > 1 ? `<section class="ios-panel review-history"><h3>Предыдущие разборы</h3><div class="list">${reviews.filter(review => review.id !== currentReview?.id).slice(0,4).map(reviewItem).join('')}</div></section>` : ''}
      </section>

      <section class="section compact-section">
        <div class="section-head"><h2>Динамика денег</h2><span class="badge">${growthRange === 'year' ? '12 месяцев' : growthRange === 'week' ? '3 месяца' : '6 месяцев'}</span></div>
        <div class="card chart-card premium-chart-card">${dualBarChart(moneySeries)}</div>
      </section>
      </section>
`;

    bindGoalsNavigation();
    bindCommon();
    $$('[data-growth-range]').forEach(button => button.addEventListener('click', () => { growthRange = button.dataset.growthRange; renderGrowth(); }));
    $('#addGoal')?.addEventListener('click', () => openGoalModal());
    $('#addHabit')?.addEventListener('click', () => openHabitModal());
    bindStrategicModules();
    $('#createAutoReview')?.addEventListener('click', openAutoWeeklyReview);
    $('#createAutoReviewCard')?.addEventListener('click', openAutoWeeklyReview);
    $('#editCurrentReview')?.addEventListener('click', () => openReviewModal(currentReview));
    $('#jumpGoals')?.addEventListener('click', () => { goalView = 'goals'; switchScreen('growth'); });
    $('#jumpHabits')?.addEventListener('click', () => $('#habitDynamics')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function reviewItem(review) {
    return `<div class="card">
      <div class="metric-row"><div class="item-title">Неделя с ${dateText(review.weekStart)}</div><div class="item-actions"><button class="mini-btn edit-review" type="button" data-id="${review.id}">✎</button><button class="mini-btn delete-review" type="button" data-id="${review.id}">×</button></div></div>
      <div class="project-metrics two-cols"><div><small>Заработано</small><strong>${money(review.income)}</strong></div><div><small>Отложено</small><strong>${money(review.saved)}</strong></div></div>
      ${review.wins ? `<div class="item-note"><b>Результаты:</b> ${escapeHtml(review.wins)}</div>` : ''}
      ${review.lesson ? `<div class="insight" style="margin-top:10px">Вывод: ${escapeHtml(review.lesson)}</div>` : ''}
      ${review.priorities ? `<div class="item-note"><b>Следующая неделя:</b> ${escapeHtml(review.priorities)}</div>` : ''}
    </div>`;
  }

  function empty(text) {
    return `<div class="empty-state"><div class="empty-icon">＋</div><h3>Пока пусто</h3><p>${escapeHtml(text)}</p></div>`;
  }

  function bindCommon() {
    $$('[data-go]').forEach(button => button.addEventListener('click', () => switchScreen(button.dataset.go)));
    $$('.habit-more').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      const panel = document.querySelector(`[data-habit-panel="${button.dataset.id}"]`);
      if (!panel) return;
      const willOpen = panel.hidden;
      $$('.habit-card-actions-panel').forEach(item => { item.hidden = true; });
      panel.hidden = !willOpen;
    }));
    $$('.task-check').forEach(input => input.addEventListener('change', () => toggleTask(input.dataset.id, input.checked)));
    $$('.habit-check').forEach(input => input.addEventListener('change', () => {
      const habit = state.habits.find(item => item.id === input.dataset.id);
      if (!habit) return;
      habit.logs ||= {};
      habit.logs[todayISO()] = input.checked;
      saveState();
      render();
    }));
    $$('.edit-task').forEach(button => button.addEventListener('click', () => openTaskModal(state.tasks.find(item => item.id === button.dataset.id))));
    $$('.delete-task').forEach(button => button.addEventListener('click', () => removeItem('tasks', button.dataset.id)));
    $$('.edit-project').forEach(button => button.addEventListener('click', () => openProjectModal(state.projects.find(item => item.id === button.dataset.id))));
    $$('.delete-project').forEach(button => button.addEventListener('click', () => removeItem('projects', button.dataset.id)));
    $$('.edit-goal').forEach(button => button.addEventListener('click', () => openGoalModal(state.goals.find(item => item.id === button.dataset.id))));
    $$('.delete-goal').forEach(button => button.addEventListener('click', () => removeItem('goals', button.dataset.id)));
    $$('.edit-habit').forEach(button => button.addEventListener('click', () => openHabitModal(state.habits.find(item => item.id === button.dataset.id))));
    $$('.delete-habit').forEach(button => button.addEventListener('click', () => removeItem('habits', button.dataset.id)));
    $$('.habit-history-btn').forEach(button => button.addEventListener('click', () => openHabitHistory(state.habits.find(item => item.id === button.dataset.id))));
    $$('.pin-habit').forEach(button => button.addEventListener('click', () => { const habit = state.habits.find(item => item.id === button.dataset.id); if (!habit) return; habit.pinned = !habit.pinned; saveState(); render(); }));
    $$('.move-habit').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      if (moveOrderedItem(state.habits, button.dataset.id, button.dataset.direction)) { saveState(); render(); }
    }));
    $$('.habit-day').forEach(button => button.addEventListener('click', () => {
      const habit = state.habits.find(item => item.id === button.dataset.id);
      if (!habit) return;
      habit.logs ||= {};
      habit.logs[button.dataset.date] = !habit.logs[button.dataset.date];
      saveState();
      render();
    }));
    bindHabitDragAndDrop();
    $$('.edit-review').forEach(button => button.addEventListener('click', () => openReviewModal(state.weeklyReviews.find(item => item.id === button.dataset.id))));
    $$('.delete-review').forEach(button => button.addEventListener('click', () => removeItem('weeklyReviews', button.dataset.id)));
  }

  function toggleTask(id, completed) {
    const task = state.tasks.find(item => item.id === id);
    if (!task) return;
    task.status = completed ? 'done' : 'todo';
    if (completed) task.isMainForDay = false;
    task.completedAt = completed ? new Date().toISOString() : null;
    if (completed && task.repeat !== 'none' && task.due && task.repeatSpawnedFor !== task.due) {
      const nextDate = parseISO(task.due);
      if (task.repeat === 'daily') nextDate.setDate(nextDate.getDate() + 1);
      if (task.repeat === 'weekly') nextDate.setDate(nextDate.getDate() + 7);
      if (task.repeat === 'monthly') nextDate.setMonth(nextDate.getMonth() + 1);
      state.tasks.push({ ...clone(task), id: uid(), due: localISO(nextDate), status: 'todo', isMainForDay: false, postponements: [], weeklyGoalId: '', completedAt: null, reminderSentFor: null, repeatSpawnedFor: null, createdAt: new Date().toISOString() });
      task.repeatSpawnedFor = task.due;
    }
    saveState();
    render();
  }

  function removeItem(collection, id, options = {}) {
    const item = state[collection]?.find(entry => entry.id === id);
    if (!item || !confirm(`Переместить «${itemTitle(collection, item)}» в корзину?`)) return;
    let related = [];
    if (collection === 'projects') {
      related = state.transactions.filter(entry => entry.projectId === id && entry.autoProjectIncome);
      related.forEach(entry => applyTransactionToAccount(entry, -1));
      state.transactions = state.transactions.filter(entry => !(entry.projectId === id && entry.autoProjectIncome));
    }
    if (collection === 'transactions') applyTransactionToAccount(item, -1);
    pushToTrash(collection, item, related);
    state[collection] = state[collection].filter(entry => entry.id !== id);
    saveState({ label: `Удалено: ${itemTitle(collection, item)}` });
    if (options.reopen === 'workoutJournal') openWorkoutJournal(); else render();
    toast('Перемещено в корзину');
  }

  function applyTransactionToAccount(transaction, direction = 1) {
    if (!transaction.accountId || !state.accounts.some(item => item.id === transaction.accountId)) transaction.accountId = getDefaultAccount().id;
    const account = state.accounts.find(item => item.id === transaction.accountId);
    if (!account) return;
    if (!Number.isFinite(Number(account.baseBalance))) account.baseBalance = Number(account.balance || 0) - accountLedgerDelta(state, account.id);
    const delta = transactionDelta(transaction) * direction;
    account.balance = Number(account.balance || 0) + delta;
  }

  function deleteTransaction(id) {
    removeItem('transactions', id);
  }

  function deleteAccount(id) {
    const account = state.accounts.find(item => item.id === id);
    if (!account) return;
    if (state.accounts.length === 1) {
      alert('Нельзя удалить единственный счёт. Измени его название или баланс.');
      return;
    }
    if (!confirm(`Удалить счёт «${account.name}»? Связанные операции будут перенесены на основной счёт.`)) return;
    let fallback = state.accounts.find(item => item.id !== id && item.isDefault) || state.accounts.find(item => item.id !== id);
    recalculateAccountBalances();
    fallback.baseBalance = Number(fallback.baseBalance || 0) + Number(account.baseBalance || 0);
    state.transactions.filter(tx => tx.accountId === id).forEach(tx => { tx.accountId = fallback.id; });
    state.accounts = state.accounts.filter(item => item.id !== id);
    if (account.isDefault) fallback.isDefault = true;
    recalculateAccountBalances();
    saveState();
    render();
  }

  function openGlobalAdd() {
    openOtherActionsMenu(currentScreen !== 'dashboard', currentScreen !== 'dashboard');
  }

  function quickCategoryButton(categoryId, label, selected, custom = false) {
    return `<button type="button" class="expense-category-chip ${selected === categoryId ? 'active' : ''} ${custom ? 'custom' : ''}" data-expense-category="${escapeHtml(categoryId)}"><span>${escapeHtml(label)}</span>${custom ? '<i aria-hidden="true">•</i>' : ''}</button>`;
  }

  const OPERATION_DRAFT_KEY = 'aos_operation_draft_v1';
  const OPERATION_MODES = [['income', 'Доход'], ['expense', 'Расход'], ['transfer', 'Перевод']];
  let operationDraft = null;

  function readOperationDraft() {
    try { return JSON.parse(safeStorage.getItem(OPERATION_DRAFT_KEY) || 'null'); }
    catch { return null; }
  }

  function captureOperationDraft() {
    if (!operationDraft) return;
    const fields = Object.fromEntries(new FormData(modalForm));
    operationDraft.common = { amount: fields.amount, date: fields.date, accountId: fields.accountId };
    operationDraft.byType[operationDraft.type] = fields;
    safeStorage.setItem(OPERATION_DRAFT_KEY, JSON.stringify(operationDraft));
  }

  function parseOperationAmount(value) {
    const text = String(value || '').trim();
    if (!/^\d+(?:[,.]\d{1,2})?$/.test(text)) return 0;
    const [whole, fraction = ''] = text.split(/[,.]/);
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    return Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
  }

  function saveHomeOperation(form) {
    const error = message => { $('#homeOperationError').textContent = message; return false; };
    captureOperationDraft();
    const data = Object.fromEntries(new FormData(form));
    const cents = parseOperationAmount(data.amount);
    if (!cents) return error('Введи сумму больше нуля, максимум с двумя знаками после запятой.');
    const amount = cents / 100;
    const source = state.accounts.find(account => account.id === data.accountId);
    const target = state.accounts.find(account => account.id === data.targetAccountId);
    const { id, type } = operationDraft;
    if (!source || !data.date) return error('Выбери счёт и дату.');
    if (type === 'transfer' && (!target || source.id === target.id)) return error('Выбери другой счёт зачисления.');
    if (type === 'transfer' && Math.round(source.balance * 100) < cents) return error('На счёте списания недостаточно средств.');
    if (type !== 'transfer' && !data.category) return error('Выбери категорию.');
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw !== null && !isReadableState(raw)) return error('Сохранённые данные приложения не читаются. Черновик оставлен. Для восстановления используй резервную копию.');
    const disk = JSON.parse(raw || '{}');
    const known = [...(disk.transactions || []), ...(disk.accountTransfers || [])].some(item => item.id === id);
    if (!known) {
      if (raw !== lastPersistedState) return error('Данные изменились в другой вкладке. Перезагрузи приложение и снова открой черновик.');
      const previous = clone(state);
      const createdAt = new Date().toISOString();
      if (type === 'transfer') {
        source.baseBalance = (Math.round(source.baseBalance * 100) - cents) / 100;
        target.baseBalance = (Math.round(target.baseBalance * 100) + cents) / 100;
        state.accountTransfers ||= [];
        state.accountTransfers.unshift({ id, amount, date: data.date, fromAccountId: source.id, toAccountId: target.id, fromName: source.name, toName: target.name, note: data.title.trim(), createdAt });
      } else {
        const transaction = { id, amount, type, date: data.date, accountId: source.id, category: data.category, title: data.title.trim() || categoryLabel(data.category), notes: data.notes || '', projectId: data.projectId || '', necessity: type === 'expense' ? data.necessity : '', scope: type === 'expense' ? data.scope : '', createdAt };
        if (!confirmTransactionNotDuplicate(transaction)) return false;
        state.transactions.push(transaction);
        if (type === 'expense') Object.assign(state.profile, { lastExpenseAccountId: source.id, lastExpenseCategory: data.category });
      }
      if (!saveState({ label: 'Добавление операции' })) {
        state = previous;
        return error('Не удалось записать операцию на устройство. Черновик оставлен в форме. Повтори сохранение после освобождения памяти.');
      }
    } else {
      state = loadState();
      lastPersistedState = raw;
    }
    safeStorage.removeItem(OPERATION_DRAFT_KEY);
    operationDraft = null;
    return 'persisted-operation';
  }

  function homeExpenseCategories(selected) {
    const categories = expenseCategoryList();
    const latest = state.transactions.filter(tx => tx.type === 'expense')
      .sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)));
    const known = new Set(categories.map(([key]) => key));
    const base = ['groceries', 'cafes', 'transport', 'taxi', 'housing', 'health'];
    const personal = [selected, ...latest.map(tx => tx.category)].find(key => known.has(key) && !base.includes(key));
    const recent = [...new Set([personal, ...base].filter(key => known.has(key)))];
    return `<div class="ios-operation-categories"><span>Быстрые категории</span><div class="expense-category-grid category-favorites">
      ${recent.map(key => quickCategoryButton(key, categories.find(([id]) => id === key)[1], selected)).join('')}</div></div>`;
  }

  function openHomeOperation(type, accountHint = '') {
    const saved = operationDraft || readOperationDraft();
    operationDraft = saved?.id && saved.common && saved.byType
      ? saved : { id: uid(), common: { amount: '', date: todayISO(), accountId: '' }, byType: {} };
    operationDraft.type = type;
    const data = operationDraft.byType[type] || {};
    const { amount, date, accountId } = operationDraft.common;
    const source = state.accounts.find(account => account.id === (accountHint || accountId))
      || (type === 'expense' && state.accounts.find(account => account.id === state.profile.lastExpenseAccountId))
      || getDefaultAccount();
    const selected = data.category || (type === 'expense' && expenseCategoryList().some(([key]) => key === state.profile.lastExpenseCategory) ? state.profile.lastExpenseCategory : '');
    const transfer = type === 'transfer';
    openModal('Новая операция', `
      <div class="ios-segments" aria-label="Тип операции">${OPERATION_MODES.map(([mode, label]) => `<button type="button" data-ios-operation="${mode}" aria-pressed="${mode === type}">${label}</button>`).join('')}</div>
      <label class="field ios-operation-sum">Сумма, ₽<input name="amount" type="text" inputmode="decimal" autocomplete="off" maxlength="18" required placeholder="0,00" value="${escapeHtml(amount || '')}"></label>
      <div class="ios-operation-context"><label class="field"><span class="ios-form-label">${headingIcon('calendar', 'Дата')}</span><input name="date" type="date" value="${escapeHtml(date || todayISO())}" required></label>
      <label class="field"><span class="ios-form-label">${headingIcon('wallet', transfer ? 'Со счёта' : 'Счёт')}</span><select name="accountId" required>${accountOptions(source.id, true, false)}</select></label></div>
      ${transfer ? `<label class="field"><span class="ios-form-label">${headingIcon('transfer', 'На счёт')}</span><select name="targetAccountId" required></select></label><p class="ios-notice">Перевод не входит в доходы и расходы.</p>`
        : `${type === 'expense' ? homeExpenseCategories(selected) : ''}
          <label class="field"><span class="ios-form-label">${headingIcon('layers', type === 'expense' ? 'Все категории' : 'Категория')}</span><select name="category" required><option value="">Выбрать категорию</option>${categoryOptions(type, selected)}</select></label>`}
      <button class="ios-shortcut" type="button" id="operationFieldsToggle" aria-expanded="false" aria-controls="operationFields">${uiIcon('note')}<span>Комментарий и детали</span>${uiIcon('arrow')}</button><div id="operationFields" hidden>
        <label class="field">Комментарий<input name="title" value="${escapeHtml(data.title || '')}"></label>
        ${transfer ? '' : `<label class="field">Проект<select name="projectId">${projectOptions(data.projectId || '')}</select></label>
          <label class="field">Примечание<textarea name="notes">${escapeHtml(data.notes || '')}</textarea></label>
          ${type === 'expense' ? `<label class="field">Обязательность<select name="necessity">${[['unknown','Не указано'],['required','Обязательная'],['optional','Необязательная']].map(([key,label]) => `<option value="${key}" ${data.necessity === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
          <label class="field">Контекст<select name="scope"><option value="personal">Личная</option><option value="work" ${data.scope === 'work' ? 'selected' : ''}>Рабочая</option></select></label>` : ''}`}
      </div>${type === 'expense' ? `<details class="ios-operation-custom"><summary>Управление категориями</summary><div id="operationCategoryTools"></div></details>` : ''}<p id="homeOperationError" role="alert"></p>`, saveHomeOperation, { submitText: 'Добавить операцию', dialogClass: 'ios-operation-modal ios-home-operation ' + (transfer ? 'a2-transfer-sheet' : 'a2-ledger-sheet') });

    $('#operationFieldsToggle').addEventListener('click', event => {
      const fields = $('#operationFields');
      fields.hidden = !fields.hidden;
      event.currentTarget.setAttribute('aria-expanded', String(!fields.hidden));
    });

    const rebuildTargets = previous => {
      const field = modalForm.elements.targetAccountId;
      if (!field) return;
      const options = state.accounts.filter(account => account.id !== modalForm.elements.accountId.value);
      field.innerHTML = '<option value="">Выбрать счёт</option>' + options.map(account => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.name)}</option>`).join('');
      field.value = options.some(account => account.id === previous) ? previous : options.length === 1 ? options[0].id : '';
    };
    rebuildTargets(data.targetAccountId);
    modalForm.elements.accountId.addEventListener('change', () => { rebuildTargets(modalForm.elements.targetAccountId?.value); captureOperationDraft(); });
    const selectCategory = id => {
      modalForm.elements.category.value = id;
      $$('[data-expense-category]', modalBody).forEach(button => button.classList.toggle('active', button.dataset.expenseCategory === id));
      captureOperationDraft();
    };
    const categoryTools = $('#operationCategoryTools');
    if (categoryTools) {
      const refreshCategories = id => {
        modalForm.elements.category.innerHTML = '<option value="">Выбрать категорию</option>' + categoryOptions(type, id);
        selectCategory(id);
        renderCategoryTools();
      };
      function renderCategoryTools() {
        categoryTools.innerHTML = `
          <label class="field">Своя категория<input id="operationCategoryName" maxlength="32" placeholder="Название"></label>
          <button type="button" class="btn" id="operationCategorySave">Добавить категорию</button>
          ${state.customExpenseCategories.map(item => `<div class="ios-custom-category"><span>${escapeHtml(item.name)}</span><button type="button" class="btn" data-remove-category="${escapeHtml(item.id)}" aria-label="Удалить категорию ${escapeHtml(item.name)}">×</button></div>`).join('')}`;
        $('#operationCategorySave').addEventListener('click', () => {
          try {
            refreshCategories(createCustomExpenseCategory($('#operationCategoryName').value));
            $('#homeOperationError').textContent = '';
          } catch (error) {
            $('#homeOperationError').textContent = error.message;
          }
        });
        $$('[data-remove-category]', categoryTools).forEach(button => button.addEventListener('click', () => {
          const id = button.dataset.removeCategory;
          const selectedId = modalForm.elements.category.value;
          if (deleteCustomExpenseCategory(id)) refreshCategories(selectedId === id ? 'other_expense' : selectedId);
        }));
      }
      renderCategoryTools();
    }
    modalForm.elements.category?.addEventListener('change', event => selectCategory(event.target.value));
    $$('[data-expense-category]', modalBody).forEach(button => button.addEventListener('click', () => selectCategory(button.dataset.expenseCategory)));
    $$('[data-ios-operation]', modalBody).forEach(button => button.addEventListener('click', () => {
      if (button.dataset.iosOperation === type) return;
      captureOperationDraft();
      openHomeOperation(button.dataset.iosOperation);
    }));
    updateOperationViewport();
    modalBody.querySelector('[data-ios-operation][aria-pressed=true]')?.focus({ preventScroll: true });
    captureOperationDraft();
  }

  window.AlexanderOSOperations = { open: openHomeOperation };

  let operationViewportFrame = 0;
  function updateOperationViewport() {
    if (!modal.open || !modal.classList.contains('ios-home-operation')) return;
    const viewport = window.visualViewport;
    const height = viewport?.height || innerHeight;
    const offsetTop = viewport?.offsetTop || 0;
    const bottom = Math.max(0, document.documentElement.clientHeight - height - offsetTop);
    modal.style.setProperty('--operation-viewport', height + 'px');
    modal.style.setProperty('--operation-bottom', bottom + 'px');
    modal.classList.toggle('ios-operation-keyboard', bottom > 80 || innerHeight - height > 80);
    cancelAnimationFrame(operationViewportFrame);
    operationViewportFrame = requestAnimationFrame(() => {
      const field = document.activeElement;
      if (!modal.open || !modalBody.contains(field) || !field.matches('input, textarea, select')) return;
      const bounds = modalBody.getBoundingClientRect();
      const control = field.getBoundingClientRect();
      if (control.bottom > bounds.bottom - 8) modalBody.scrollTop += control.bottom - bounds.bottom + 8;
      else if (control.top < bounds.top + 8) modalBody.scrollTop += control.top - bounds.top - 8;
    });
  }

  modalBody.addEventListener('focusin', updateOperationViewport);
  modalBody.addEventListener('input', () => { if (modal.classList.contains('ios-home-operation')) captureOperationDraft(); });
  modalBody.addEventListener('change', () => { if (modal.classList.contains('ios-home-operation')) captureOperationDraft(); });
  window.visualViewport?.addEventListener('resize', updateOperationViewport);
  window.visualViewport?.addEventListener('scroll', updateOperationViewport);

  function openOtherActionsMenu(includeFinance, includeTask) {
    const actions = [
      ...(includeFinance ? [['income','plus','Доход'], ['expense','minus','Расход'], ['transfer','transfer','Перевод']] : []),
      ...(includeTask ? [['task','check','Задача']] : []),
      ['project','layers','Проект'], ['note','note','Заметка'], ['focus','target','Фокус дня'], ['weight','health','Вес']
    ];
    openModal('Добавить', `
      <div class="ios-add-menu">
        ${actions.map(([id, icon, label]) => `<button type="button" data-quick="${id}">
          <span class="ios-icon-tile ${id === 'expense' ? 'ios-negative' : ''}">${uiIcon(icon)}</span>
          <span>${label}</span>${uiIcon('arrow')}
        </button>`).join('')}
      </div>`, null, { hideActions: true, dialogClass: 'quick-add-dialog' });
    const handlers = { task: openTaskModal, project: openProjectModal, note: openKnowledgeNoteModal, focus: openFocusModule, weight: openBodyLogModal };
    $$('[data-quick]', modalBody).forEach(button => button.addEventListener('click', () => {
      const action = button.dataset.quick;
      closeModal();
      if (Object.hasOwn(handlers, action)) handlers[action]();
      else openHomeOperation(action);
    }));
  }

  let modalScrollLockY = 0;
  function lockBodyForModal() {
    modalScrollLockY = window.scrollY || window.pageYOffset || 0;
    document.body.classList.add('modal-open');
    document.body.style.top = `-${modalScrollLockY}px`;
  }

  function unlockBodyForModal() {
    if (!document.body.classList.contains('modal-open')) return;
    document.body.classList.remove('modal-open');
    document.body.style.top = '';
    window.scrollTo(0, modalScrollLockY || 0);
  }

  function openModal(title, body, action, options = {}) {
    modal.classList.remove('quick-add-dialog', 'ios-operation-modal', 'ios-home-operation', 'ios-operation-keyboard', 'ios-finance-tool-dialog', 'a2-ledger-sheet', 'a2-transfer-sheet');
    if (options.dialogClass) modal.classList.add(...options.dialogClass.split(' '));
    modalTitle.textContent = title;
    modalBody.innerHTML = body;
    modalAction = action;
    $('#modalClose').toggleAttribute('autofocus', modal.classList.contains('ios-home-operation'));
    modalActions.hidden = Boolean(options.hideActions);
    modalSubmit.textContent = options.submitText || 'Сохранить';
    if (!modal.open) { lockBodyForModal(); modal.showModal(); }
    modalBody.scrollTop = 0;
  }

  function closeModal() {
    if (modal.classList.contains('ios-home-operation')) {
      operationDraft = null;
      safeStorage.removeItem(OPERATION_DRAFT_KEY);
    }
    modalAction = null;
    modalForm.reset();
    modal.classList.remove('workout-dialog', 'video-workout-dialog', 'settings-dialog', 'quick-add-dialog', 'ios-operation-modal', 'ios-home-operation', 'ios-operation-keyboard', 'ios-finance-tool-dialog', 'a2-ledger-sheet', 'a2-transfer-sheet');
    if (modal.open) modal.close();
    unlockBodyForModal();
  }

  modal.addEventListener('close', unlockBodyForModal);

  function projectOptions(selectedId = '') {
    return `<option value="">Без проекта</option>${state.projects.map(project => `<option value="${project.id}" ${selectedId === project.id ? 'selected' : ''}>${escapeHtml(project.name)}</option>`).join('')}`;
  }

  function accountOptions(selectedId = '', precise = false, showBalance = true) {
    const selected = selectedId || getDefaultAccount().id;
    return state.accounts.map(account => `<option value="${escapeHtml(account.id)}" ${selected === account.id ? 'selected' : ''}>${escapeHtml(account.name)}${showBalance ? ' · ' + (precise ? dashboardMoney.format(account.balance) + ' ₽' : money(account.balance)) : ''}</option>`).join('');
  }

  function openTaskModal(item = null) {
    openModal(item ? 'Изменить задачу' : 'Новая задача', `
      <div class="field"><label>Задача</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Что конкретно нужно сделать"></div>
      <div class="form-grid">
        <div class="field"><label>Проект</label><select name="projectId">${projectOptions(item?.projectId || '')}</select></div>
        <div class="field"><label>Статус</label><select name="status">${[['todo', 'К выполнению'], ['doing', 'В работе'], ['waiting', 'Жду'], ['deferred', 'Отложено'], ['done', 'Выполнено']].map(([value, label]) => `<option value="${value}" ${item?.status === value || (!item && value === 'todo') ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Приоритет</label><select name="priority"><option value="high" ${item?.priority === 'high' ? 'selected' : ''}>Высокий</option><option value="medium" ${!item || item?.priority === 'medium' ? 'selected' : ''}>Средний</option><option value="low" ${item?.priority === 'low' ? 'selected' : ''}>Низкий</option></select></div>
        <div class="field"><label>Дата</label><input name="due" type="date" value="${item?.due || todayISO()}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Время</label><input name="dueTime" type="time" value="${item?.dueTime || ''}"></div>
        <div class="field"><label>Напоминание</label><select name="reminder"><option value="none" ${!item || item?.reminder === 'none' ? 'selected' : ''}>Без напоминания</option><option value="at_time" ${item?.reminder === 'at_time' ? 'selected' : ''}>В указанное время</option><option value="1h" ${item?.reminder === '1h' ? 'selected' : ''}>За 1 час</option><option value="day_before" ${item?.reminder === 'day_before' ? 'selected' : ''}>За день</option></select></div>
      </div>
      <div class="field"><label>Повторение</label><select name="repeat"><option value="none" ${!item || item?.repeat === 'none' ? 'selected' : ''}>Не повторять</option><option value="daily" ${item?.repeat === 'daily' ? 'selected' : ''}>Каждый день</option><option value="weekly" ${item?.repeat === 'weekly' ? 'selected' : ''}>Каждую неделю</option><option value="monthly" ${item?.repeat === 'monthly' ? 'selected' : ''}>Каждый месяц</option></select></div>
      <div class="field"><label>Цель недели</label><select name="weeklyGoalId" id="taskWeeklyGoalSelect">${taskWeeklyGoalOptions(item?.due || todayISO(), item?.weeklyGoalId || '')}</select></div>
      <div class="field"><label class="task-weekly-checkbox-label"><input type="checkbox" name="isMainForDay" value="yes" ${item?.isMainForDay ? 'checked' : ''}> Главная задача этого дня</label></div>
      ${item ? `<div class="field"><label>Причина переноса (если переносишь дату вперёд или откладываешь)</label><select name="delayReason"><option value="">Без переноса</option>${TASK_DELAY_REASONS.map(reason => `<option value="${reason}">${reason}</option>`).join('')}</select></div>` : ''}
      <div class="field"><label>Комментарий</label><textarea name="notes" placeholder="Детали, ссылка или критерий выполнения">${escapeHtml(item?.notes || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      if (!data.title.trim()) return false;
      const project = state.projects.find(projectItem => projectItem.id === data.projectId);
      data.project = project?.name || item?.project || '';
      data.isMainForDay = data.isMainForDay === 'yes' && data.status !== 'done';
      const reason = data.delayReason || '';
      delete data.delayReason;
      if (data.weeklyGoalId && !taskWeekGoals(taskWeekKey(data.due)).some(goal => goal.id === data.weeklyGoalId)) data.weeklyGoalId = '';
      const movedLater = Boolean(item?.due && data.due > item.due);
      const newlyDeferred = Boolean(item && item.status !== 'deferred' && data.status === 'deferred');
      if ((movedLater || newlyDeferred) && !reason) { alert('При переносе или откладывании задачи укажи причину.'); return false; }
      const isNewDate = !item || item.due !== data.due || item.status === 'done';
      if (data.status !== 'done' && data.due && isNewDate && state.tasks.filter(task => task.id !== item?.id && task.due === data.due && task.status !== 'done').length >= 3) {
        alert('На этот день уже есть 3 активные задачи. Выбери другую дату или заверши одну из них.'); return false;
      }
      if (data.isMainForDay) state.tasks.forEach(task => { if (task.due === data.due) task.isMainForDay = false; });
      if (item) {
        if (movedLater || newlyDeferred) {
          item.postponements ||= [];
          item.postponements.push({ from: item.due || '', to: data.due, reason, details: '', at: new Date().toISOString() });
        }
        Object.assign(item, data, { completedAt: data.status === 'done' ? (item.completedAt || new Date().toISOString()) : null });
      } else {
        const task = { id: uid(), ...data, postponements: [], createdAt: new Date().toISOString(), completedAt: data.status === 'done' ? new Date().toISOString() : null, reminderSentFor: null };
        state.tasks.push(task);
        notifyTaskCreated(task);
      }
      return true;
    });
    modalBody.querySelector('[name="due"]')?.addEventListener('change', event => {
      const select = modalBody.querySelector('#taskWeeklyGoalSelect');
      if (!select) return;
      select.innerHTML = taskWeeklyGoalOptions(event.target.value, select.value);
    });
  }

  function categoryOptions(type, selected = '') {
    const list = type === 'income' ? INCOME_CATEGORIES : expenseCategoryList();
    return list.map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
  }

  function openTransactionModal(item = null, presetType = 'expense') {
    const type = item?.type || presetType;
    openModal(item ? 'Изменить операцию' : type === 'income' ? 'Новый доход' : 'Новый расход', `
      <div class="form-grid">
        <div class="field"><label>Тип</label><select name="type" id="transactionType"><option value="expense" ${type === 'expense' ? 'selected' : ''}>Расход</option><option value="income" ${type === 'income' ? 'selected' : ''}>Доход</option></select></div>
        <div class="field"><label>Сумма, ₽</label><input name="amount" type="number" min="0.01" step="0.01" required value="${item?.amount ?? ''}" inputmode="decimal"></div>
      </div>
      <div class="field"><label>Название</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Например, продукты или зарплата"></div>
      <div class="form-grid">
        <div class="field"><label>Категория</label><select name="category" id="transactionCategory">${categoryOptions(type, item?.category || (type === 'income' ? 'salary' : 'groceries'))}</select></div>
        <div class="field"><label>Дата</label><input name="date" type="date" value="${item?.date || todayISO()}"></div>
      </div>
      <div id="expenseDetails" ${type === 'income' ? 'hidden' : ''}>
        <div class="form-grid">
          <div class="field"><label>Характер траты</label><select name="necessity"><option value="required" ${item?.necessity === 'required' ? 'selected' : ''}>Обязательная</option><option value="optional" ${!item || item?.necessity !== 'required' ? 'selected' : ''}>Необязательная</option></select></div>
          <div class="field"><label>Контекст</label><select name="scope"><option value="personal" ${!item || item?.scope !== 'work' ? 'selected' : ''}>Личная</option><option value="work" ${item?.scope === 'work' ? 'selected' : ''}>Рабочая</option></select></div>
        </div>
      </div>
      <div class="field"><label>Связать с проектом</label><select name="projectId">${projectOptions(item?.projectId || '')}</select></div>
      <div class="field"><label>Счёт</label><select name="accountId">${accountOptions(item?.accountId || getDefaultAccount().id)}</select><small>Доход пополнит выбранный счёт, расход уменьшит его баланс.</small></div>
      <div class="field"><label>Комментарий</label><textarea name="notes" placeholder="На что именно или откуда доход">${escapeHtml(item?.notes || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.amount = Number(data.amount || 0);
      if (!data.title.trim() || data.amount <= 0) return false;
      if (data.type === 'income') { data.necessity = ''; data.scope = ''; }
      const candidate = { id: item?.id || uid(), ...data, createdAt: item?.createdAt || new Date().toISOString() };
      if (!confirmTransactionNotDuplicate(candidate, item?.id || '')) return false;
      if (item) {
        applyTransactionToAccount(item, -1);
        Object.assign(item, candidate);
        applyTransactionToAccount(item, 1);
      } else {
        state.transactions.push(candidate);
        applyTransactionToAccount(candidate, 1);
      }
      return true;
    });
    $('#transactionType').addEventListener('change', event => {
      const select = $('#transactionCategory');
      select.innerHTML = categoryOptions(event.target.value, event.target.value === 'income' ? 'salary' : 'groceries');
      modalTitle.textContent = event.target.value === 'income' ? 'Новый доход' : 'Новый расход';
      $('#expenseDetails').hidden = event.target.value === 'income';
    });
  }

  function openAccountModal(item = null) {
    openModal(item ? 'Изменить счёт' : 'Новый счёт', `
      <div class="field"><label>Название</label><input name="name" required value="${escapeHtml(item?.name || '')}" placeholder="Основная карта, наличные, вклад"></div>
      <div class="form-grid">
        <div class="field"><label>Тип</label><select name="type"><option value="card" ${!item || item?.type === 'card' ? 'selected' : ''}>Карта</option><option value="cash" ${item?.type === 'cash' ? 'selected' : ''}>Наличные</option><option value="savings" ${item?.type === 'savings' ? 'selected' : ''}>Накопительный счёт</option><option value="investment" ${item?.type === 'investment' ? 'selected' : ''}>Инвестиции</option></select></div>
        <div class="field"><label>Назначение</label><select name="purpose"><option value="general" ${!item || !isCushionAccount(item) ? 'selected' : ''}>Обычный счёт</option><option value="cushion" ${item && isCushionAccount(item) ? 'selected' : ''}>Финансовая подушка</option></select></div>
      </div>
      <div class="field"><label>Текущий баланс, ₽</label><input name="balance" type="number" step="0.01" required value="${item?.balance ?? 0}"></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      const desiredBalance = Number(data.balance || 0);
      if (!data.name.trim()) return false;
      if (item) {
        delete data.balance;
        Object.assign(item, data);
        setAccountCurrentBalance(item, desiredBalance);
      } else {
        state.accounts.push({ id: uid(), ...data, baseBalance: desiredBalance, balance: desiredBalance });
      }
      recalculateAccountBalances();
      return true;
    });
  }

  function openObligationModal(item = null) {
    openModal(item ? 'Изменить обязательство' : 'Новое обязательство', `
      <div class="field"><label>Название</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Клиент должен оплатить, кредит, аренда"></div>
      <div class="form-grid">
        <div class="field"><label>Тип</label><select name="type"><option value="expected" ${item?.type === 'expected' ? 'selected' : ''}>Ожидаемый доход</option><option value="payment" ${!item || item?.type === 'payment' ? 'selected' : ''}>Обязательный платёж</option><option value="debt" ${item?.type === 'debt' ? 'selected' : ''}>Долг</option></select></div>
        <div class="field"><label>Сумма, ₽</label><input name="amount" type="number" min="0.01" step="0.01" required value="${item?.amount ?? ''}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Дата</label><input name="dueDate" type="date" value="${item?.dueDate || todayISO()}"></div>
        <div class="field"><label>Статус</label><select name="status"><option value="open" ${!item || item?.status === 'open' ? 'selected' : ''}>Открыто</option><option value="received" ${item?.status === 'received' ? 'selected' : ''}>Получено</option><option value="paid" ${item?.status === 'paid' ? 'selected' : ''}>Оплачено</option></select></div>
      </div>
      <details class="a2-card">
        <summary>Данные кредита</summary>
        <div class="form-grid">
          <div class="field"><label>Первоначальная сумма, ₽</label><input name="initialAmount" type="number" min="0" step="0.01" value="${Number(item?.initialAmount) || ''}"></div>
          <div class="field"><label>Обязательный платёж, ₽</label><input name="monthlyPayment" type="number" min="0" step="0.01" value="${Number(item?.monthlyPayment) || ''}"></div>
        </div>
        <div class="field"><label>Срок полного погашения</label><input name="payoffDate" type="date" value="${escapeHtml(item?.payoffDate || '')}"></div>
      </details>
      <div class="field"><label>Комментарий</label><textarea name="notes">${escapeHtml(item?.notes || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.amount = Number(data.amount || 0);
      if (!data.title.trim() || data.amount <= 0) return false;
      data.initialAmount = data.initialAmount ? Number(data.initialAmount) : null;
      data.monthlyPayment = data.monthlyPayment ? Number(data.monthlyPayment) : null;
      if (data.type === 'debt' && data.initialAmount !== null && data.initialAmount < data.amount) {
        const input = form.elements.initialAmount;
        input.closest('details').open = true;
        input.setCustomValidity('Первоначальная сумма должна быть не меньше остатка.');
        input.reportValidity();
        input.addEventListener('input', () => input.setCustomValidity(''), {once:true});
        return false;
      }
      if (item) Object.assign(item, data); else state.obligations.push({ id: uid(), ...data });
      return true;
    });
  }

  function openSettlementModal(item) {
    if (!item) return;
    const isIncome = item.type === 'expected';
    openModal(isIncome ? 'Получить доход' : 'Оплатить обязательство', `
      <div class="insight ${isIncome ? '' : 'warning'}">Будет создана финансовая операция на ${money(item.amount)} и обязательство закроется.</div>
      <div class="field"><label>Счёт</label><select name="accountId">${accountOptions(item.accountId || '')}</select></div>
      <div class="field"><label>Дата</label><input name="date" type="date" value="${todayISO()}"></div>
      <div class="field"><label>Название операции</label><input name="title" required value="${escapeHtml(item.title)}"></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      const transaction = { id: uid(), title: data.title, type: isIncome ? 'income' : 'expense', amount: Number(item.amount || 0), date: data.date || todayISO(), category: item.category || (isIncome ? 'other_income' : 'debt_payment'), accountId: data.accountId || item.accountId || '', notes: `Закрытие: ${item.title}`, createdAt: new Date().toISOString(), recurringRuleId: item.recurringRuleId || '' };
      if (!confirmTransactionNotDuplicate(transaction)) return false;
      state.transactions.push(transaction);
      applyTransactionToAccount(transaction, 1);
      item.status = isIncome ? 'received' : 'paid';
      item.settledTransactionId = transaction.id;
      return true;
    }, { submitText: isIncome ? 'Получено' : 'Оплачено' });
  }

  function projectIncomeCategory(type) {
    if (type === 'client') return 'client';
    if (type === 'personal') return 'project_income';
    if (type === 'job') return 'salary';
    return 'other_income';
  }

  function syncProjectMonthlyIncome(project, amount, monthKey) {
    if (!project?.id || !monthKey) return;
    const start = `${monthKey}-01`;
    let tx = state.transactions.find(item => item.type === 'income' && item.projectId === project.id && item.projectIncomeMonth === monthKey && item.autoProjectIncome);
    if (tx) {
      applyTransactionToAccount(tx, -1);
      if (amount > 0) {
        tx.title = `${project.name} - доход`;
        tx.amount = amount;
        tx.date = start;
        tx.category = projectIncomeCategory(project.type);
        applyTransactionToAccount(tx, 1);
      } else {
        state.transactions = state.transactions.filter(item => item.id !== tx.id);
      }
      return;
    }
    if (amount > 0) {
      tx = { id: uid(), title: `${project.name} - доход`, type: 'income', amount, date: start, category: projectIncomeCategory(project.type), accountId: getDefaultAccount().id, notes: `Автосинхронизация проекта: ${project.name}`, projectId: project.id, autoProjectIncome: true, projectIncomeMonth: monthKey };
      state.transactions.push(tx);
      applyTransactionToAccount(tx, 1);
    }
  }

  function openProjectModal(item = null) {
    const actualMonth = monthKey(new Date());
    const existingIncome = item ? state.transactions.find(tx => tx.type === 'income' && tx.projectId === item.id && tx.projectIncomeMonth === actualMonth && tx.autoProjectIncome) : null;
    openModal(item ? 'Изменить проект' : 'Новый проект', `
      <div class="field"><label>Название</label><input name="name" required value="${escapeHtml(item?.name || '')}" placeholder="Например, Dmitry Auto"></div>
      <div class="form-grid">
        <div class="field"><label>Тип</label><select name="type"><option value="client" ${!item || item?.type === 'client' ? 'selected' : ''}>Клиент</option><option value="personal" ${item?.type === 'personal' ? 'selected' : ''}>Свой проект</option><option value="job" ${item?.type === 'job' ? 'selected' : ''}>Зарплата / работа</option></select></div>
        <div class="field"><label>Статус</label><select name="status"><option value="active" ${!item || item?.status === 'active' ? 'selected' : ''}>Активен</option><option value="growth" ${item?.status === 'growth' ? 'selected' : ''}>Развитие</option><option value="paused" ${item?.status === 'paused' ? 'selected' : ''}>Пауза</option><option value="completed" ${item?.status === 'completed' ? 'selected' : ''}>Завершён</option></select></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>План в месяц, ₽</label><input name="value" type="number" min="0" value="${item?.value ?? 0}"></div>
        <div class="field"><label>Статус оплаты</label><select name="paymentStatus"><option value="not_due" ${!item || item?.paymentStatus === 'not_due' ? 'selected' : ''}>Не ожидается</option><option value="waiting" ${item?.paymentStatus === 'waiting' ? 'selected' : ''}>Ожидается</option><option value="paid" ${item?.paymentStatus === 'paid' ? 'selected' : ''}>Получено</option><option value="overdue" ${item?.paymentStatus === 'overdue' ? 'selected' : ''}>Просрочено</option></select></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Месяц фактического дохода</label><input name="actualMonth" type="month" value="${actualMonth}"></div>
        <div class="field"><label>Фактически пришло, ₽</label><input name="actualIncome" type="number" min="0" value="${existingIncome?.amount ?? 0}"></div>
      </div>
      <div class="field"><label>Дата следующей оплаты</label><input name="paymentDate" type="date" value="${item?.paymentDate || ''}"></div>
      <div class="field"><label>Следующий шаг</label><textarea name="next" placeholder="Одно конкретное действие">${escapeHtml(item?.next || '')}</textarea></div>
      <div class="field"><label>Заметки</label><textarea name="notes" placeholder="Контекст, договорённости, идеи">${escapeHtml(item?.notes || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.value = Number(data.value || 0);
      const actualIncome = Number(data.actualIncome || 0);
      const actualMonth = data.actualMonth || monthKey(new Date());
      delete data.actualIncome;
      delete data.actualMonth;
      if (!data.name.trim()) return false;
      let target = item;
      if (item) Object.assign(item, data); else { target = { id: uid(), debt: 0, startDate: todayISO(), ...data }; state.projects.push(target); }
      syncProjectMonthlyIncome(target, actualIncome, actualMonth);
      return true;
    });
  }

  function openGoalModal(item = null, annualSource = null) {
    openModal(item ? 'Изменить цель' : 'Новая цель', `
      <div class="field"><label>Цель</label><input name="title" required value="${escapeHtml(item?.title || annualSource?.title || '')}" placeholder="Например, капитал 1 000 000 ₽"></div>
      <div class="form-grid">
        <div class="field"><label>Сейчас</label><input name="current" type="number" min="0" step="any" value="${item?.current ?? (annualSource ? '' : 0)}"></div>
        <div class="field"><label>Цель</label><input name="target" type="number" min="1" step="any" value="${item?.target ?? (annualSource ? '' : 100)}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Единица</label><input name="unit" value="${escapeHtml(item?.unit || '')}" placeholder="₽, клиентов, книг"></div>
        <div class="field"><label>План на месяц</label><input name="monthlyPlan" type="number" min="0" step="any" value="${item?.monthlyPlan ?? 0}"></div>
      </div>
      <div class="form-grid">
        <div class="field"><label>Срок</label><input name="deadline" type="date" value="${item?.deadline || ''}"></div>
        <div class="field"><label>Автоматически брать из</label><select name="autoSource"><option value="none" ${!item || item?.autoSource === 'none' ? 'selected' : ''}>Обновлять вручную</option><option value="capital" ${item?.autoSource === 'capital' ? 'selected' : ''}>Текущий капитал</option><option value="monthlyIncome" ${item?.autoSource === 'monthlyIncome' ? 'selected' : ''}>Доход за месяц</option></select></div>
      </div>
      <div class="field"><label>Следующее действие</label><textarea name="nextAction" placeholder="Что сделать дальше">${escapeHtml(item?.nextAction || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.current = Number(data.current || 0);
      data.target = Number(data.target || (annualSource ? 0 : 1));
      if (annualSource && !item) data.source2027Id = annualSource.sourceId;
      data.monthlyPlan = Number(data.monthlyPlan || 0);
      data.title = String(data.title || '').trim();
      data.unit = String(data.unit || '').trim();
      data.nextAction = String(data.nextAction || '').trim();
      if (!data.title) return false;
      if (data.autoSource === 'none' && data.target > 0 && data.current >= data.target) data.completedAt = item?.completedAt || new Date().toISOString();
      else if (item?.completedAt && data.autoSource === 'none' && data.current < data.target) data.completedAt = '';
      if (item) {
        Object.assign(item, data, { updatedAt: new Date().toISOString() });
      } else {
        state.goals = [{ id: uid(), ...data, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, ...state.goals];
      }
      return true;
    });
  }

  function openHabitModal(item = null) {
    const days = [[1, 'Пн'], [2, 'Вт'], [3, 'Ср'], [4, 'Чт'], [5, 'Пт'], [6, 'Сб'], [0, 'Вс']];
    openModal(item ? 'Изменить привычку' : 'Новая привычка', `
      <div class="field"><label>Название</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Полезное действие"></div>
      <div class="field"><label>Цель выполнений в неделю</label><input name="targetPerWeek" type="number" min="1" max="7" value="${item?.targetPerWeek ?? 5}"></div>
      <div class="field"><label>Дни</label><div class="checkbox-row">${days.map(([value, label]) => `<label class="day-checkbox"><input type="checkbox" name="schedule" value="${value}" ${(item?.schedule || [1, 2, 3, 4, 5]).includes(value) ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div></div>
    `, form => {
      const formData = new FormData(form);
      const title = String(formData.get('title') || '').trim();
      const schedule = formData.getAll('schedule').map(Number);
      if (!title || !schedule.length) return false;
      const data = { title, targetPerWeek: Number(formData.get('targetPerWeek') || schedule.length), schedule };
      if (item) Object.assign(item, data); else state.habits.push({ id: uid(), ...data, logs: {} });
      return true;
    });
  }

  function openReviewModal(item = null, preset = null) {
    openModal(item ? 'Изменить недельный разбор' : 'Недельный разбор', `
      <div class="field"><label>Неделя начинается</label><input name="weekStart" type="date" value="${item?.weekStart || preset?.weekStart || localISO(startOfWeek(new Date()))}"></div>
      <div class="form-grid">
        <div class="field"><label>Заработано, ₽</label><input name="income" type="number" min="0" value="${item?.income ?? preset?.income ?? 0}"></div>
        <div class="field"><label>Отложено, ₽</label><input name="saved" type="number" min="0" value="${item?.saved ?? preset?.saved ?? 0}"></div>
      </div>
      <div class="field"><label>Что сделал и какой результат получил</label><textarea name="wins" placeholder="Не занятость, а фактический результат">${escapeHtml(item?.wins || preset?.wins || '')}</textarea></div>
      <div class="field"><label>Что провалил</label><textarea name="failures">${escapeHtml(item?.failures || preset?.failures || '')}</textarea></div>
      <div class="field"><label>Куда слил время</label><textarea name="timeLeaks">${escapeHtml(item?.timeLeaks || preset?.timeLeaks || '')}</textarea></div>
      <div class="field"><label>Главный вывод</label><textarea name="lesson">${escapeHtml(item?.lesson || preset?.lesson || '')}</textarea></div>
      <div class="field"><label>3 приоритета следующей недели</label><textarea name="priorities">${escapeHtml(item?.priorities || preset?.priorities || '')}</textarea></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      data.income = Number(data.income || 0);
      data.saved = Number(data.saved || 0);
      if (item) Object.assign(item, data); else state.weeklyReviews.push({ id: uid(), ...data, createdAt: new Date().toISOString() });
      return true;
    });
  }

  async function notifyTaskCreated(task) {
    if (!('Notification' in window) || !state.profile.notificationsEnabled || Notification.permission !== 'granted') return;
    const due = task.due ? `${dateText(task.due)}${task.dueTime ? ` в ${task.dueTime}` : ''}` : 'без срока';
    await showNotification('Задача добавлена', `${task.title} · ${due}`, `task-created-${task.id}`);
  }

  async function showNotification(title, body, tag) {
    try {
      if (!('serviceWorker' in navigator) || Notification.permission !== 'granted') return;
      const registration = await navigator.serviceWorker.ready;
      await registration.showNotification(title, { body, tag, icon: './icon-192.png', badge: './icon-192.png', data: { url: './' } });
    } catch (error) {
      console.error(error);
    }
  }

  function reminderDate(task) {
    if (!task.due || task.reminder === 'none') return null;
    const time = task.dueTime || '09:00';
    const due = new Date(`${task.due}T${time}:00`);
    if (task.reminder === '1h') due.setHours(due.getHours() - 1);
    if (task.reminder === 'day_before') due.setDate(due.getDate() - 1);
    return due;
  }

  async function checkTaskReminders() {
    if (!('Notification' in window) || !state.profile.notificationsEnabled || Notification.permission !== 'granted') return;
    const now = new Date();
    let changed = false;
    for (const task of state.tasks) {
      if (task.status === 'done') continue;
      const reminder = reminderDate(task);
      if (!reminder) continue;
      const key = `${task.due}-${task.dueTime}-${task.reminder}`;
      if (now >= reminder && now <= addDays(reminder, 1) && task.reminderSentFor !== key) {
        await showNotification('Напоминание о задаче', task.title, `task-reminder-${task.id}-${key}`);
        task.reminderSentFor = key;
        changed = true;
      }
    }
    if (changed) saveState();
  }

  let lifeReturnScreen = 'tasks';

  let screenTransition;
  function animateScreen() {
    if (!app.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    screenTransition?.cancel();
    screenTransition = app.animate(
      [{opacity:.86,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],
      {duration:160,easing:'cubic-bezier(.2,.75,.25,1)'}
    );
  }

  function switchScreen(screen) {
    if (screen === 'life') lifeReturnScreen = currentScreen === 'growth' ? 'growth' : 'tasks';
    setFloatingAddVisible(false);
    if (currentScreen === screen && app.firstElementChild) {
      window.scrollTo({top:0,behavior:'instant'});
      return;
    }
    currentScreen = screen;
    render();
    window.scrollTo({top:0,behavior:'instant'});
    animateScreen();
  }

  function toast(message) {
    const node = document.createElement('div');
    node.className = 'toast';
    node.textContent = message;
    document.body.appendChild(node);
    setTimeout(() => node.remove(), 2200);
  }

  function openKnowledgeBase() {
    renderKnowledgeBase();
  }

  function renderKnowledgeBase() {
    const folders = state.noteFolders;
    const notes = state.notes.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    openModal('База мыслей и идей', `
      <div class="knowledge-toolbar"><button class="btn primary" type="button" id="addNoteFolder">+ Папка</button><button class="btn secondary" type="button" id="addKnowledgeNote">+ Запись</button></div>
      <div class="folder-chip-row">${folders.map(folder => `<button type="button" class="chip knowledge-folder" data-folder="${folder.id}">${escapeHtml(folder.name)} <small>${notes.filter(note => note.folderId === folder.id).length}</small></button>`).join('')}</div>
      <div class="list knowledge-list">${notes.length ? notes.map(note => `<div class="card knowledge-note" data-folder-id="${note.folderId}"><div class="metric-row"><div><div class="item-title">${escapeHtml(note.title)}</div><div class="item-meta">${escapeHtml(folders.find(folder => folder.id === note.folderId)?.name || 'Без папки')} · ${longDateText((note.updatedAt || note.createdAt).slice(0,10))}</div></div><div class="item-actions"><button class="mini-btn edit-note" type="button" data-id="${note.id}">✎</button><button class="mini-btn delete-note" type="button" data-id="${note.id}">×</button></div></div><div class="item-note">${escapeHtml(note.body).replace(/\n/g,'<br>')}</div>${note.tags ? `<div class="pill-row"><span class="badge">${escapeHtml(note.tags)}</span></div>` : ''}</div>`).join('') : empty('Создайте первую запись, идею или рабочую заметку.')}</div>
    `, null, { hideActions: true });
    $('#addNoteFolder')?.addEventListener('click', () => {
      const name = prompt('Название папки');
      if (!name?.trim()) return;
      state.noteFolders.push({ id: uid(), name: name.trim(), createdAt: new Date().toISOString() }); saveState(); modal.close(); renderKnowledgeBase();
    });
    $('#addKnowledgeNote')?.addEventListener('click', () => openKnowledgeNoteModal());
    $$('.knowledge-folder').forEach(button => button.addEventListener('click', () => {
      $$('.knowledge-note').forEach(note => note.hidden = note.dataset.folderId !== button.dataset.folder);
    }));
    $$('.edit-note').forEach(button => button.addEventListener('click', () => openKnowledgeNoteModal(state.notes.find(note => note.id === button.dataset.id))));
    $$('.delete-note').forEach(button => button.addEventListener('click', () => { const note = state.notes.find(item => item.id === button.dataset.id); if (!note || !confirm(`Переместить «${note.title}» в корзину?`)) return; pushToTrash('notes', note); state.notes = state.notes.filter(item => item.id !== note.id); saveState({ label: `Удалена заметка: ${note.title}` }); modal.close(); renderKnowledgeBase(); }));
  }

  function openKnowledgeNoteModal(item = null) {
    const folderOptions = state.noteFolders.map(folder => `<option value="${folder.id}" ${item?.folderId === folder.id ? 'selected' : ''}>${escapeHtml(folder.name)}</option>`).join('');
    openModal(item ? 'Изменить запись' : 'Новая запись', `
      <div class="field"><label>Папка</label><select name="folderId">${folderOptions}</select></div>
      <div class="field"><label>Заголовок</label><input name="title" required value="${escapeHtml(item?.title || '')}" placeholder="Например, запуск новых кампаний"></div>
      <div class="field"><label>Мысли, идеи, контекст</label><textarea name="body" rows="10" required>${escapeHtml(item?.body || '')}</textarea></div>
      <div class="field"><label>Теги</label><input name="tags" value="${escapeHtml(item?.tags || '')}" placeholder="реклама, идея, SenyaMarketing"></div>
      <div class="field"><label>Связать с проектом</label><select name="projectId">${projectOptions(item?.projectId || '')}</select></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      if (!data.title.trim() || !data.body.trim()) return false;
      if (item) Object.assign(item, data, { updatedAt: new Date().toISOString() }); else state.notes.push({ id: uid(), ...data, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return true;
    });
  }

  async function derivePinHash(pin, saltBytes) {
    const encoder = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: 180000, hash: 'SHA-256' }, keyMaterial, 256);
    return bytesToBase64(bits);
  }

  function securityAvailable() {
    return Boolean(window.isSecureContext && window.PublicKeyCredential && navigator.credentials);
  }

  function lockApp(message = '') {
    if (!(security.pinEnabled || security.faceIdEnabled) || !lockScreen) return;
    appLocked = true;
    document.body.classList.add('app-locked');
    lockScreen.hidden = false;
    unlockFaceIdButton.hidden = !security.faceIdEnabled;
    unlockPinForm.hidden = !security.pinEnabled;
    const faceOrb = $('.face-orb');
    if (faceOrb) faceOrb.hidden = !security.faceIdEnabled;
    $('.lock-divider')?.toggleAttribute('hidden', !security.pinEnabled || !security.faceIdEnabled);
    $('.lock-card h2').textContent = security.faceIdEnabled ? 'Разблокировка Face ID' : 'Введите PIN-код';
    lockHint.textContent = message || (security.faceIdEnabled ? 'Подтверди вход, чтобы открыть личные данные.' : 'Введи PIN-код для доступа к данным.');
    lockError.textContent = '';
    unlockPinInput.value = '';
    if (faceStatus) {
      faceStatus.hidden = !security.faceIdEnabled;
      faceStatus.className = 'face-status waiting';
      faceStatus.innerHTML = '<span></span> Ожидание Face ID';
    }
    clearTimeout(faceAutoTimer);
    if (security.faceIdEnabled && document.visibilityState !== 'hidden') {
      faceAutoTimer = setTimeout(() => unlockWithFaceId({ automatic: true }), 260);
    } else if (security.pinEnabled && document.visibilityState !== 'hidden') {
      setTimeout(() => unlockPinInput?.focus(), 120);
    }
  }

  function unlockApp() {
    appLocked = false;
    faceUnlockPending = false;
    clearTimeout(faceAutoTimer);
    document.body.classList.remove('app-locked');
    if (lockScreen) lockScreen.hidden = true;
    if (lockError) lockError.textContent = '';
    lastActivityAt = Date.now();
  }

  async function unlockWithFaceId(options = {}) {
    if (faceUnlockPending) return false;
    if (!security.faceIdEnabled || !security.faceCredentialId || !securityAvailable()) {
      lockError.textContent = 'Face ID недоступен на этом устройстве.';
      if (faceStatus) {
        faceStatus.className = 'face-status error';
        faceStatus.innerHTML = '<span></span> Face ID недоступен';
      }
      return false;
    }
    faceUnlockPending = true;
    try {
      lockError.textContent = '';
      if (faceStatus) {
        faceStatus.className = 'face-status scanning';
        faceStatus.innerHTML = '<span></span> Проверка Face ID';
      }
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      await navigator.credentials.get({
        publicKey: {
          challenge,
          timeout: 60000,
          userVerification: 'required',
          allowCredentials: [{ type: 'public-key', id: base64ToBytes(security.faceCredentialId), transports: ['internal'] }]
        },
        mediation: 'optional'
      });
      security.failedAttempts = 0;
      if (faceStatus) {
        faceStatus.className = 'face-status success';
        faceStatus.innerHTML = '<span></span> Успешно';
      }
      setTimeout(unlockApp, 160);
      return true;
    } catch (error) {
      console.error(error);
      faceUnlockPending = false;
      if (faceStatus) {
        faceStatus.className = 'face-status error';
        faceStatus.innerHTML = '<span></span> Повтори Face ID';
      }
      lockError.textContent = options.automatic ? 'Не удалось запустить Face ID автоматически. Нажми «Повторить Face ID».' : error?.name === 'NotAllowedError' ? 'Проверка отменена. Повтори или введи PIN.' : 'Не удалось пройти Face ID.';
      return false;
    }
  }

  async function verifyPin(pin) {
    if (!security.pinEnabled) return false;
    if (Date.now() < security.blockedUntil) {
      const seconds = Math.ceil((security.blockedUntil - Date.now()) / 1000);
      lockError.textContent = `Слишком много попыток. Повтори через ${seconds} сек.`;
      return false;
    }
    const hash = await derivePinHash(String(pin || ''), base64ToBytes(security.pinSalt));
    if (hash === security.pinHash) {
      security.failedAttempts = 0;
      unlockApp();
      return true;
    }
    security.failedAttempts += 1;
    if (security.failedAttempts >= 5) {
      security.blockedUntil = Date.now() + 30000;
      security.failedAttempts = 0;
      lockError.textContent = '5 неверных попыток. Вход заблокирован на 30 секунд.';
    } else {
      lockError.textContent = `Неверный PIN. Осталось попыток: ${5 - security.failedAttempts}.`;
    }
    unlockPinInput?.select();
    return false;
  }

  async function setupPin() {
    if (!globalThis.crypto?.subtle) { alert('Шифрование PIN недоступно в этом браузере. Открой Alexander OS через HTTPS.'); return; }
    const pin = prompt('Придумай PIN-код из 4–8 цифр. Не используй дату рождения.');
    if (pin === null) return;
    if (!/^\d{4,8}$/.test(pin)) {
      alert('PIN должен содержать от 4 до 8 цифр.');
      return;
    }
    const repeat = prompt('Повтори PIN-код.');
    if (repeat !== pin) {
      alert('PIN-коды не совпадают.');
      return;
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    security.pinSalt = bytesToBase64(salt);
    security.pinHash = await derivePinHash(pin, salt);
    security.pinEnabled = true;
    saveSecurity();
    closeModal();
    toast('PIN-код включён');
    if (currentScreen === 'settings') renderSettings();
  }

  function disablePin() {
    if (!security.pinEnabled) return;
    if (!confirm(security.faceIdEnabled ? 'Отключить PIN-код? Face ID останется единственным способом входа.' : 'Отключить PIN-код? Защита приложения будет выключена.')) return;
    security.pinEnabled = false;
    security.pinHash = '';
    security.pinSalt = '';
    if (!security.faceIdEnabled) security.faceCredentialId = '';
    saveSecurity();
    closeModal();
    if (currentScreen === 'settings') renderSettings();
    toast('PIN-код отключён');
  }

  async function enableFaceId() {
    if (!securityAvailable()) {
      alert('Face ID для веб-приложения доступен только на поддерживаемом устройстве через HTTPS. Открой установленный Alexander OS на iPhone.');
      return;
    }
    try {
      const credential = await navigator.credentials.create({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rp: { name: 'Alexander OS' },
          user: {
            id: crypto.getRandomValues(new Uint8Array(16)),
            name: 'alexander-os-local-user',
            displayName: state.profile.name || 'Пользователь'
          },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          timeout: 60000,
          attestation: 'none',
          authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required' }
        }
      });
      if (!credential) throw new Error('Credential was not created');
      security.faceCredentialId = bytesToBase64(credential.rawId);
      security.faceIdEnabled = true;
      saveSecurity();
      closeModal();
      toast('Face ID включён');
      if (currentScreen === 'settings') renderSettings();
    } catch (error) {
      console.error(error);
      alert(error?.name === 'NotAllowedError' ? 'Настройка Face ID отменена.' : 'Не удалось включить Face ID на этом устройстве.');
    }
  }

  function disableFaceId() {
    if (!security.faceIdEnabled) return;
    if (!confirm('Отключить Face ID для Alexander OS?')) return;
    security.faceIdEnabled = false;
    security.faceCredentialId = '';
    saveSecurity();
    closeModal();
    if (currentScreen === 'settings') renderSettings();
    toast('Face ID отключён');
  }

  function openSecuritySettings() {
    openModal('Безопасность', `
      <div class="security-overview">
        <div class="security-shield">⌾</div>
        <div><strong>${security.pinEnabled || security.faceIdEnabled ? 'Защита включена' : 'Защита выключена'}</strong><small>Локальная блокировка приложения на этом устройстве</small></div>
      </div>
      <div class="settings-list card security-list">
        <button type="button" class="settings-row" id="securityPin"><span>PIN-код<small>${security.pinEnabled ? 'Включён · нажми, чтобы изменить' : 'Можно использовать отдельно или вместе с Face ID'}</small></span><b>${security.pinEnabled ? 'Изменить' : 'Включить'}</b></button>
        ${security.pinEnabled ? '<button type="button" class="settings-row danger-soft" id="disablePin"><span>Отключить PIN<small>Face ID останется единственным способом входа</small></span><b>›</b></button>' : ''}
        <button type="button" class="settings-row" id="securityFace"><span>Face ID<small>${security.faceIdEnabled ? 'Автоматически при открытии' : securityAvailable() ? 'Можно включить без PIN' : 'Недоступен в этом браузере'}</small></span><b>${security.faceIdEnabled ? 'Отключить' : 'Включить'}</b></button>
        <label class="settings-row select-row"><span>Автоблокировка<small>При бездействии</small></span><select id="autoLockMinutes"><option value="0" ${Number(state.profile.autoLockMinutes || 0) === 0 ? 'selected' : ''}>Никогда</option><option value="1" ${Number(state.profile.autoLockMinutes || 0) === 1 ? 'selected' : ''}>Через 1 минуту</option><option value="5" ${Number(state.profile.autoLockMinutes || 0) === 5 ? 'selected' : ''}>Через 5 минут</option><option value="15" ${Number(state.profile.autoLockMinutes || 0) === 15 ? 'selected' : ''}>Через 15 минут</option></select></label>
        <label class="settings-row switch-row"><span>Блокировать при сворачивании<small>Рекомендуется для финансовых данных</small></span><input id="lockOnBackground" type="checkbox" ${state.profile.lockOnBackground !== false ? 'checked' : ''}></label>
      </div>
      <div class="privacy-note"><b>Важно:</b> Face ID запускается автоматически при открытии, если он включён. Приложение не блокируется, пока ты сам не включишь Face ID или PIN-код.</div>
    `, null, { hideActions: true });
    $('#securityPin')?.addEventListener('click', setupPin);
    $('#disablePin')?.addEventListener('click', disablePin);
    $('#securityFace')?.addEventListener('click', () => security.faceIdEnabled ? disableFaceId() : enableFaceId());
    $('#autoLockMinutes')?.addEventListener('change', event => { state.profile.autoLockMinutes = Number(event.target.value || 0); saveState({ snapshot: false }); toast('Автоблокировка сохранена'); });
    $('#lockOnBackground')?.addEventListener('change', event => { state.profile.lockOnBackground = event.target.checked; saveState({ snapshot: false }); toast('Настройка сохранена'); });
  }

  function openProfileSettings() {
    openModal('Профиль', `
      <div class="profile-editor-head"><div class="settings-avatar"><img src="assets/home/imgA.svg" alt="" width="24" height="24"></div><div><b>Alexander OS</b><small>Персональные настройки</small></div></div>
      <div class="field"><label>Имя</label><input name="name" value="${escapeHtml(state.profile.name || '')}" required></div>
      ${profileAppearance()}
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      state.profile.name = String(data.name || '').trim() || 'Пользователь';
      return true;
    });
    bindProfileAppearance();
  }

  function openFinancePreferences() {
    const selectedIncomeMonth = monthKey(new Date());
    const selectedIncomeTarget = getIncomeTargetForMonth(selectedIncomeMonth);
    openModal('Финансы и цели', `
      <div class="settings-help-card">
        <b>Как работает цель дохода</b>
        <p>Фактический доход считается автоматически из операций типа «Доход» за выбранный месяц. Здесь ты задаёшь только план.</p>
      </div>
      <div class="form-grid">
        <div class="field"><label>Месяц цели дохода</label><input name="incomeTargetMonth" id="incomeTargetMonth" type="month" value="${selectedIncomeMonth}"></div>
        <div class="field"><label>Цель дохода на месяц, ₽</label><input name="monthlyIncomeTarget" id="monthlyIncomeTarget" type="number" min="0" value="${selectedIncomeTarget}"></div>
      </div>
      <div class="form-grid"><div class="field"><label>Цель капитала, ₽</label><input name="capitalTarget" type="number" min="0" value="${state.profile.capitalTarget}"></div><div class="field"><label>Цель подушки, ₽</label><input name="cushionTarget" type="number" min="0" value="${state.profile.cushionTarget}"></div></div>
      <div class="field"><label>Лимит расходов по умолчанию, ₽</label><input name="monthlyExpenseLimit" type="number" min="0" step="0.01" value="${state.profile.monthlyExpenseLimit}"></div>
    `, form => {
      const data = Object.fromEntries(new FormData(form));
      const incomeMonth = String(data.incomeTargetMonth || monthKey(new Date()));
      const incomeTarget = Number(data.monthlyIncomeTarget || 0);
      state.profile.monthlyIncomeTargets = state.profile.monthlyIncomeTargets || {};
      state.profile.monthlyIncomeTargets[incomeMonth] = incomeTarget;
      if (incomeMonth === monthKey(new Date())) state.profile.monthlyIncomeTarget = incomeTarget;
      state.profile.capitalTarget = Number(data.capitalTarget || 0);
      state.profile.cushionTarget = Number(data.cushionTarget || 0);
      state.profile.monthlyExpenseLimit = Number(data.monthlyExpenseLimit || 0);
      return true;
    });
    $('#incomeTargetMonth')?.addEventListener('change', event => {
      const input = $('#monthlyIncomeTarget');
      if (input) input.value = getIncomeTargetForMonth(event.target.value);
    });
  }

  function openAppearanceSettings() {
    openModal('Внешний вид', `
      <p class="modal-description">Пять тем используют одну систему контрастов, поэтому текст, поля и кнопки остаются читаемыми.</p>
      <div class="theme-picker exact-theme-picker" role="radiogroup">
        ${[['black','Чёрная','#000000','Премиальная'],['emerald','Изумрудная','#42e778','Основная'],['neonlime','Неон лайм','#d7ff19','Контрастная'],['graphite','Графитовая','#59636b','Нейтральная'],['light','Светлая','#f5f7f6','Дневная']].map(([key,label,color,subtitle]) => `<button type="button" class="theme-choice ${state.profile.theme === key ? 'active' : ''}" data-theme-modal="${key}" role="radio" aria-checked="${state.profile.theme === key}"><span style="--theme-dot:${color}"></span><b>${label}</b><small>${subtitle}</small></button>`).join('')}
      </div>`, null, { hideActions: true });
    $$('[data-theme-modal]', modalBody).forEach(button => button.addEventListener('click', () => {
      state.profile.theme = button.dataset.themeModal;
      saveState({ snapshot: false });
      applyTheme();
      closeModal();
      render();
      toast('Тема изменена');
    }));
  }


  const WORKOUT_GROUPS = [
    ['all', 'Все'], ['chest', 'Грудь'], ['back', 'Спина'], ['legs', 'Ноги'], ['shoulders', 'Плечи'], ['arms', 'Руки'], ['core', 'Корпус'], ['glutes', 'Ягодицы']
  ];

  const WORKOUT_EXERCISES = [
    {
      id:'squat', group:'legs', title:'Приседания с весом тела', sets:'3 подхода', reps:'8–12 повторений',
      note:'Поставь стопы примерно на ширине плеч. Отведи таз назад и вниз, сохраняя стопы полностью на полу. Колени направляй по линии носков.',
      mistakes:['Колени заваливаются внутрь','Пятки отрываются от пола','Движение выполняется слишком быстро'],
      easier:'Приседание до стула', harder:'Гоблет-присед с лёгким весом', muscles:'Ноги и ягодицы', icon:'squat',
      videoId:'BPBX4HTcVcs', source:'World Class Россия', videoLabel:'Приседания: правильная техника'
    },
    {
      id:'pushup', group:'chest', title:'Отжимания', sets:'3 подхода', reps:'6–15 повторений',
      note:'Сохраняй прямую линию от головы до пяток. Ладони немного шире плеч. Опускай корпус контролируемо и не проваливай поясницу.',
      mistakes:['Локти сильно разведены в стороны','Таз опускается раньше корпуса','Шея вытягивается вперёд'],
      easier:'Отжимания от высокой опоры', harder:'Медленное опускание на 3 секунды', muscles:'Грудь, трицепс и корпус', icon:'pushup',
      videoId:'jjwKTsl4HWE', source:'World Class Россия', videoLabel:'Отжимания: правильная техника'
    },
    {
      id:'row', group:'back', title:'Тяга в наклоне', sets:'3 подхода', reps:'8–12 повторений',
      note:'Отведи таз назад, сохрани нейтральную спину и тяни вес к нижним рёбрам. Плечи не поднимай к ушам.',
      mistakes:['Спина округляется','Корпус раскачивается','Вес тянется только руками'],
      easier:'Тяга одной рукой с опорой', harder:'Пауза в верхней точке', muscles:'Спина и задняя поверхность плеч', icon:'row',
      videoId:'n2tuBztj5tk', source:'Сергей Сивец', videoLabel:'Тяга гантелей к поясу'
    },
    {
      id:'lunge', group:'legs', title:'Выпады назад', sets:'3 подхода', reps:'8–10 на ногу',
      note:'Шагни назад достаточно далеко, чтобы передняя стопа оставалась полностью на полу. Опускайся плавно и отталкивайся серединой передней стопы.',
      mistakes:['Переднее колено заваливается внутрь','Слишком короткий шаг','Потеря равновесия из-за спешки'],
      easier:'Выпад с опорой рукой', harder:'Выпад с лёгкими гантелями', muscles:'Ноги и ягодицы', icon:'lunge',
      videoId:'d3xVz2ObWyg', source:'Иван Красавин', videoLabel:'Выпады: техника и частые ошибки'
    },
    {
      id:'plank', group:'core', title:'Планка на предплечьях', sets:'3 подхода', reps:'20–45 секунд',
      note:'Поставь локти под плечами, напряги живот и ягодицы. Тело образует прямую линию. Закончи подход до того, как поясница начнёт прогибаться.',
      mistakes:['Поясница провисает','Таз поднят слишком высоко','Задерживается дыхание'],
      easier:'Планка с колен', harder:'Дольше удерживать при идеальной форме', muscles:'Корпус, плечи и ягодицы', icon:'plank',
      videoId:'R73Q4uiFJ-Q', source:'Твой тренер', videoLabel:'Планка: техника и нюансы'
    },
    {
      id:'sideplank', group:'core', title:'Боковая планка', sets:'2–3 подхода', reps:'15–35 секунд на сторону',
      note:'Локоть держи под плечом. Подними таз и сохрани корпус прямым. Не разворачивай грудную клетку к полу.',
      mistakes:['Плечо уходит к уху','Таз опускается','Корпус вращается вперёд'],
      easier:'Боковая планка с согнутыми коленями', harder:'Подъём верхней ноги', muscles:'Боковая поверхность корпуса', icon:'plank',
      videoId:'nBc0g3rhi8I', source:'Трамонтана', videoLabel:'Боковая планка: техника выполнения'
    },
    {
      id:'press', group:'shoulders', title:'Жим гантелей над головой', sets:'3 подхода', reps:'8–12 повторений',
      note:'Напряги корпус и не переразгибай поясницу. Поднимай вес вертикально, не выталкивая голову вперёд.',
      mistakes:['Сильный прогиб в пояснице','Плечи поднимаются к ушам','Вес опускается без контроля'],
      easier:'Жим сидя с лёгкими гантелями', harder:'Пауза в верхней точке', muscles:'Плечи и трицепс', icon:'press',
      videoId:'X5bgyaiWoJI', source:'Кузница Спорта', videoLabel:'Жим гантелей сидя'
    },
    {
      id:'curl', group:'arms', title:'Сгибание рук со штангой', sets:'2–3 подхода', reps:'10–15 повторений',
      note:'Локти держи рядом с корпусом. Поднимай вес без раскачивания и медленно возвращай его вниз.',
      mistakes:['Корпус раскачивается','Локти уходят вперёд','Вес бросается вниз'],
      easier:'Лёгкие гантели поочерёдно', harder:'Медленная негативная фаза', muscles:'Бицепс и предплечья', icon:'curl',
      videoId:'8ignu7DXOWw', source:'Олег Гундуров', videoLabel:'Сгибание рук со штангой стоя'
    },
    {
      id:'bridge', group:'glutes', title:'Ягодичный мост', sets:'3 подхода', reps:'12–15 повторений',
      note:'Толкайся пятками, поднимай таз до прямой линии корпуса и не переразгибай поясницу. В верхней точке напряги ягодицы.',
      mistakes:['Толчок идёт носками','Поясница переразгибается','Колени расходятся или заваливаются'],
      easier:'Меньшая амплитуда', harder:'Одноногий мост после освоения базы', muscles:'Ягодицы и задняя поверхность бедра', icon:'bridge',
      videoId:'96SMWKjpYLg', source:'Алеся, фитнес-тренер', videoLabel:'Ягодичный мост: правильная техника'
    }
  ];

  function workoutGoalLabel(value) {
    return ({ health:'Общее здоровье', strength:'Сила', endurance:'Выносливость', mobility:'Подвижность' })[value] || 'Общее здоровье';
  }

  function workoutLevelLabel(value) {
    return ({ beginner:'Начальный', intermediate:'Средний', advanced:'Опытный' })[value] || 'Начальный';
  }

  function workoutIconSvg(type) {
    const paths = {
      squat:'<path d="M28 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12Z"/><path d="m27 16-7 10 8 7 11-2 7 11M20 26 10 37l9 13M39 31l-2 18M11 37H3M37 49h9"/>',
      pushup:'<circle cx="49" cy="19" r="5"/><path d="m44 23-17 4-11 13 22 1 12 8M27 27l-8 12M16 40 5 48M38 41l-7 9"/>',
      row:'<circle cx="22" cy="13" r="5"/><path d="m19 18 12 9 13 2M31 27l-10 8-4 15M31 27l8 21M44 29l10-5M51 21l6 6"/>',
      lunge:'<circle cx="26" cy="11" r="5"/><path d="m25 16-2 17 15 5 11 12M23 33 10 43 4 51M38 38l9-3"/>',
      plank:'<circle cx="52" cy="24" r="4"/><path d="m47 27-20 4-13 13M27 31 8 34M14 44 5 50M27 31l20 13M47 44h10"/>',
      press:'<circle cx="31" cy="15" r="5"/><path d="M31 20v20M20 30h22M22 29 16 9M40 29l6-20M12 9h8M42 9h8M25 40l-5 14M37 40l5 14"/>',
      curl:'<circle cx="30" cy="13" r="5"/><path d="M30 18v20M22 24l-7 13M38 24l8 13M13 36h7M42 36h8M25 38l-4 15M35 38l4 15"/>',
      bridge:'<circle cx="50" cy="34" r="4"/><path d="M46 36 31 29 18 35 8 48M31 29l8 20M18 35l-5 14M8 48H3M39 49h8"/>'
    };
    return `<svg class="exercise-svg" viewBox="0 0 64 64" aria-hidden="true">${paths[type] || paths.squat}</svg>`;
  }

  function workoutPlan(profile) {
    const days = Math.max(2, Math.min(5, Number(profile.days || 3)));
    const templates = [
      { title:'Всё тело A', subtitle:'Ноги, грудь, спина и корпус', ids:['squat','pushup','row','plank'] },
      { title:'Всё тело B', subtitle:'Ноги, плечи, ягодицы и руки', ids:['lunge','press','bridge','curl'] },
      { title:'Мобильность и корпус', subtitle:'Контроль движения и восстановление', ids:['plank','sideplank','bridge'] },
      { title:'Сила всего тела', subtitle:'Контролируемая техника без отказа', ids:['squat','row','pushup','press'] },
      { title:'Функциональная тренировка', subtitle:'Выносливость и координация', ids:['lunge','pushup','plank','bridge'] }
    ];
    return templates.slice(0, days);
  }

  function workoutNutritionMarkup(profile) {
    const goal = workoutGoalLabel(profile.goal);
    return `<div class="nutrition-grid">
      <article><span>🥗</span><b>Основа тарелки</b><small>Овощи или фрукты, источник белка и сложные углеводы.</small></article>
      <article><span>🥚</span><b>Белок регулярно</b><small>Добавляй яйца, рыбу, птицу, бобовые, творог или другой удобный источник.</small></article>
      <article><span>💧</span><b>Вода</b><small>Пей в течение дня и дополнительно после активной тренировки.</small></article>
      <article><span>🍚</span><b>Энергия для занятий</b><small>Перед тренировкой подойдёт обычный приём пищи без переедания.</small></article>
    </div><p class="workout-disclaimer">Цель: ${escapeHtml(goal)}. Рекомендации общие и не заменяют врача или тренера. При боли, травме, головокружении или резком ухудшении самочувствия остановись.</p>`;
  }

  function workoutGroupLabel(group) {
    return Object.fromEntries(WORKOUT_GROUPS)[group] || 'Упражнение';
  }

  function workoutYoutubeUrl(item) {
    return `https://www.youtube.com/watch?v=${item.videoId}`;
  }

  function workoutThumbUrl(item) {
    return `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`;
  }

  function workoutVideoPosterInner(item, compact = false) {
    return `<img loading="lazy" src="${workoutThumbUrl(item)}" alt="Видео: ${escapeHtml(item.title)}"><span class="video-shade"></span><button type="button" class="workout-play ${compact ? 'compact' : ''}" data-play-workout-video="${item.id}" aria-label="Воспроизвести ${escapeHtml(item.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 7 8 5-8 5Z"/></svg></button><span class="video-source">${escapeHtml(item.source)}</span>`;
  }

  function workoutVideoShell(item, compact = false) {
    return `<div class="workout-video-shell ${compact ? 'compact' : ''}" data-video-shell="${item.id}">${workoutVideoPosterInner(item, compact)}</div>`;
  }

  function workoutFavoriteButton(item) {
    const active = (state.workoutFavorites || []).includes(item.id);
    return `<button type="button" class="workout-favorite ${active ? 'active' : ''}" data-toggle-workout-favorite="${item.id}" aria-pressed="${active}" aria-label="${active ? 'Убрать из избранного' : 'Добавить в избранное'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z"/></svg></button>`;
  }

  function workoutVideoCard(item) {
    return `<article class="workout-video-card" data-workout-item="${item.id}">
      ${workoutVideoShell(item)}
      <div class="workout-video-copy">
        <div class="workout-video-title"><div><span>${escapeHtml(workoutGroupLabel(item.group))}</span><h4>${escapeHtml(item.title)}</h4><p>${escapeHtml(item.muscles)} · ${escapeHtml(item.videoLabel)}</p></div>${workoutFavoriteButton(item)}</div>
        <div class="workout-video-metrics"><span>${escapeHtml(item.sets)}</span><span>${escapeHtml(item.reps)}</span></div>
        <details class="workout-technique"><summary>Техника и частые ошибки <i>⌄</i></summary><p>${escapeHtml(item.note)}</p><b>Частые ошибки</b><ul>${item.mistakes.map(value => `<li>${escapeHtml(value)}</li>`).join('')}</ul><div class="workout-variants"><span><small>Проще</small>${escapeHtml(item.easier)}</span><span><small>Сложнее</small>${escapeHtml(item.harder)}</span></div></details>
        <div class="workout-video-actions"><button type="button" class="btn primary" data-play-workout-video="${item.id}">Смотреть</button><button type="button" class="btn secondary" data-open-workout-youtube="${item.id}">Открыть в YouTube</button></div>
      </div>
    </article>`;
  }

  function workoutExerciseCards(group = 'all') {
    const items = WORKOUT_EXERCISES.filter(item => group === 'all' || item.group === group);
    return items.length ? items.map(workoutVideoCard).join('') : empty('Для этой группы пока нет видео.');
  }

  function workoutReelCard(item) {
    return `<article class="workout-reel" data-workout-item="${item.id}">
      ${workoutVideoShell(item)}
      <div class="workout-reel-copy"><div><span>${escapeHtml(workoutGroupLabel(item.group))}</span><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.muscles)}</p></div>${workoutFavoriteButton(item)}</div>
      <div class="workout-reel-meta"><span>${escapeHtml(item.sets)}</span><span>${escapeHtml(item.reps)}</span></div>
      <button type="button" class="btn primary full" data-play-workout-video="${item.id}">Запустить видео</button>
    </article>`;
  }

  function workoutReelsMarkup(group = 'all') {
    const items = WORKOUT_EXERCISES.filter(item => group === 'all' || item.group === group);
    return items.length ? items.map(workoutReelCard).join('') : empty('Для этой группы пока нет видео.');
  }

  function workoutFavoritesMarkup() {
    const ids = new Set(state.workoutFavorites || []);
    const items = WORKOUT_EXERCISES.filter(item => ids.has(item.id));
    return items.length ? items.map(workoutVideoCard).join('') : `<div class="workout-empty-favorites"><span>☆</span><h3>Избранное пусто</h3><p>Нажимай на звезду у упражнения, чтобы быстро возвращаться к нему.</p></div>`;
  }

  function workoutFiltersMarkup(target, selected = 'all') {
    return `<div class="exercise-filters workout-video-filters">${WORKOUT_GROUPS.map(([key,label]) => `<button type="button" class="chip ${selected===key?'active':''}" data-workout-filter="${key}" data-filter-target="${target}">${label}</button>`).join('')}</div>`;
  }

  function openWorkoutModal() {
    openBodyProfileModal();
  }


  function renderSettings(target = app) {
    const notificationSupported = 'Notification' in window && 'serviceWorker' in navigator;
    const notificationStatus = !notificationSupported ? 'Не поддерживаются' : Notification.permission === 'granted' && state.profile.notificationsEnabled ? 'Включены' : Notification.permission === 'denied' ? 'Запрещены' : 'Выключены';
    const securityStatus = security.faceIdEnabled && security.pinEnabled ? 'Face ID + PIN' : security.faceIdEnabled ? 'Face ID' : security.pinEnabled ? 'PIN-код' : 'Не настроена';
    target.innerHTML = `
      <section class="settings-screen v11-settings ios-settings-screen">
        <button class="card settings-profile-card" type="button" id="profileSettings">
          <div class="settings-avatar"><img src="assets/home/imgA.svg" alt="" width="24" height="24"></div><div><h2>${escapeHtml(state.profile.name || 'Пользователь')}</h2><p>Имя и профиль</p></div><span>›</span>
        </button>

        <section class="settings-list ios-settings-group"><h2>Параметры</h2>
          <button class="settings-row" type="button" id="securitySettings"><i class="settings-icon">◇</i><span>Безопасность<small>${securityStatus} · автоблокировка</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="financePreferences"><i class="settings-icon">▥</i><span>Финансы и цели<small>Доход по месяцам, капитал, подушка и лимит</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="notificationSettings"><i class="settings-icon">♢</i><span>Уведомления<small>${notificationStatus}</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="budgetSettings"><i class="settings-icon">◷</i><span>Деньги до зарплаты<small>Дата зарплаты и дневной лимит</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="bodySettings"><i class="settings-icon">◉</i><span>Параметры тела<small>Рост, вес, возраст и цель</small></span><b>›</b></button>
        </section>

        ${profileAppearance()}

        <section class="settings-list ios-settings-group"><h2>Данные и резервные копии</h2>
          <button class="settings-row featured" type="button" id="exportEncryptedData"><i class="settings-icon">⇧</i><span>Резервное копирование<small>Защищённая копия .aos</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="exportData"><i class="settings-icon">⇩</i><span>Экспорт JSON<small>Полная копия всех данных</small></span><b>›</b></button>
          <label class="settings-row file-row"><i class="settings-icon">↺</i><span>Импорт данных<small>Точное восстановление JSON или .aos</small></span><b>›</b><input id="importData" type="file" accept=".json,.aos,application/json,application/octet-stream"></label>
          <button class="settings-row" type="button" id="exportChatGPT"><i class="settings-icon">✦</i><span>Отчёт для ChatGPT<small>Финансы, задачи, цели, тренировки и заметки</small></span><b>›</b></button>
        </section>

        <section class="settings-list ios-settings-group stability-settings"><h2>Обслуживание</h2>
          <button class="settings-row" type="button" id="openHistory"><i class="settings-icon">↶</i><span>История изменений<small>${state.history.length} сохранённых состояний</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="openTrash"><i class="settings-icon">⌫</i><span>Корзина<small>${state.trash.length} удалённых записей</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="openDiagnostics"><i class="settings-icon">✓</i><span>Диагностика системы<small>${state.profile.lastDiagnosticsAt ? `Последняя: ${longDateText(state.profile.lastDiagnosticsAt.slice(0,10))}` : 'Проверка базы и автоматические тесты'}</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="openRecurringFromSettings"><i class="settings-icon">↻</i><span>Регулярные операции<small>${state.recurringRules.length} правил</small></span><b>›</b></button>
        </section>

        <section class="settings-list ios-settings-group"><h2>Помощь</h2>
          <button class="settings-row" type="button" id="openKnowledgeBase"><i class="settings-icon">◫</i><span>База мыслей<small>${state.notes.length} записей · ${state.noteFolders.length} папок</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="installHelp"><i class="settings-icon">▯</i><span>Установка на iPhone<small>Добавить на экран «Домой»</small></span><b>›</b></button>
          <button class="settings-row" type="button" id="lockNow"><i class="settings-icon">⌁</i><span>${security.pinEnabled || security.faceIdEnabled ? 'Заблокировать сейчас<small>Проверить Face ID или PIN</small>' : 'Настроить блокировку<small>Выбрать Face ID или PIN</small>'}</span><b>›</b></button>
        </section>
        <section class="settings-list ios-settings-group"><h2>Сброс данных</h2><button class="settings-row danger" type="button" id="resetData"><i class="settings-icon">×</i><span>Сбросить все данные<small>Действие нельзя отменить</small></span><b>›</b></button></section>
        <p class="app-version">Alexander OS · ${escapeHtml(window.ALEXANDER_OS_BUILD || '2.1')}</p>
      </section>`;

    $('#profileSettings')?.addEventListener('click', openProfileSettings);
    $('#securitySettings')?.addEventListener('click', openSecuritySettings);
    $('#financePreferences')?.addEventListener('click', openFinancePreferences);
    $('#lockNow')?.addEventListener('click', () => {
      if (security.pinEnabled || security.faceIdEnabled) lockApp();
      else openSecuritySettings();
    });
    $('#openKnowledgeBase')?.addEventListener('click', openKnowledgeBase);
    $('#openHistory')?.addEventListener('click', openHistoryManager);
    $('#openTrash')?.addEventListener('click', openTrashManager);
    $('#openDiagnostics')?.addEventListener('click', openDiagnostics);
    $('#openRecurringFromSettings')?.addEventListener('click', openRecurringRules);
    $('#notificationSettings')?.addEventListener('click', openNotificationPreferences);
    $('#budgetSettings')?.addEventListener('click', openBudgetModule);
    $('#bodySettings')?.addEventListener('click', openBodyProfileModal);
    $('#installHelp')?.addEventListener('click', () => openModal('Установка на iPhone', `
      <ol class="ios-settings-steps"><li>Открой Alexander OS в Safari.</li><li>Нажми «Поделиться».</li><li>Выбери «На экран Домой», затем «Добавить».</li></ol>
    `, null, { hideActions: true }));
    $('#exportData')?.addEventListener('click', exportData);
    $('#exportEncryptedData')?.addEventListener('click', exportEncryptedData);
    $('#exportChatGPT')?.addEventListener('click', exportChatGPTData);
    $('#importData')?.addEventListener('change', importData);
    bindProfileAppearance();
    $('#resetData')?.addEventListener('click', () => {
      if (!confirm('Точно удалить все данные и вернуть стартовую версию?')) return;
      state = freshState();
      saveState();
      closeModal();
      applyTheme();
      render();
      toast('Данные сброшены');
    });
  }

  function profileAppearance() {
    const tones = [['black','Глубокий чёрный','#08140f'],['emerald','Изумрудный','#13efa0'],['neonlime','Бирюзовый','#48f6da']];
    const selected = document.documentElement.dataset.aosTone;
    return `<section class="card a2-appearance">
      <h2>Оформление</h2>
      <div class="a2-tone-picker" role="group" aria-label="Цветовая гамма">${tones.map(([key,label,color]) =>
        `<button type="button" data-theme-inline="${key}" aria-pressed="${selected === key}"><i style="--swatch:${color}" aria-hidden="true"></i>${label}</button>`).join('')}</div>
      </section>`;
  }

  function bindProfileAppearance() {
    $$('[data-theme-inline]').forEach(button => button.onclick = () => {
      state.profile.theme = button.dataset.themeInline;
      saveState({snapshot:false});
      applyTheme();
      $$('[data-theme-inline]').forEach(choice => choice.setAttribute('aria-pressed',String(choice === button)));
    });
  }

  function openSettingsModal() {
    openModal('Настройки', '', null, { hideActions: true });
    modal.classList.add('settings-dialog');
    renderSettings(modalBody);
    requestAnimationFrame(() => { modalBody.scrollTop = 0; });
  }

  function openNotificationPreferences() {
    const supported = 'Notification' in window && 'serviceWorker' in navigator;
    const permitted = supported && Notification.permission === 'granted' && state.profile.notificationsEnabled;
    const blocked = supported && Notification.permission === 'denied';
    openModal('Уведомления', `
      <p class="ios-tool-note">${!supported ? 'Для уведомлений на iPhone открой Alexander OS с экрана «Домой».' :
        blocked ? 'Разреши уведомления для Alexander OS в настройках iPhone или браузера.' :
        permitted ? 'Напоминания включены на этом устройстве.' : 'Включи уведомления и напоминания о задачах.'}</p>
      ${supported && !blocked ? `<button type="button" class="btn primary" id="toggleDeviceNotifications">${permitted ? 'Выключить' : 'Включить'}</button>` : ''}
    `, null, { hideActions: true });
    $('#toggleDeviceNotifications')?.addEventListener('click', async () => {
      if (permitted) {
        state.profile.notificationsEnabled = false;
        saveState();
      } else {
        try { await requestNotifications(); }
        catch { toast('Не удалось изменить разрешение на уведомления'); }
      }
      if (modal.open && modalTitle.textContent === 'Уведомления') openNotificationPreferences();
    });
  }

  async function requestNotifications() {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      alert('Этот браузер не поддерживает уведомления. На iPhone сначала установи приложение на экран Домой и открой его оттуда.');
      return;
    }
    const permission = await Notification.requestPermission();
    state.profile.notificationsEnabled = permission === 'granted';
    saveState();
    if (modal.open && modalBody.querySelector('.ios-settings-screen')) renderSettings(modalBody);
    else if (currentScreen === 'settings') renderSettings();
    if (permission === 'granted') {
      await showNotification('Alexander OS', 'Уведомления включены. Новые задачи и напоминания будут показываться на устройстве.', 'notifications-enabled');
    } else {
      alert('Разрешение не выдано. Его можно изменить в настройках уведомлений iPhone или браузера.');
    }
  }

  async function shareOrDownloadFile(filename, content, type = 'text/plain') {
    const file = new File([content], filename, { type });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return true;
      } catch (error) {
        if (error?.name === 'AbortError') return false;
      }
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }

  async function deriveBackupKey(password, salt) {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 250000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  async function encryptBackupPayload(payload, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveBackupKey(password, salt);
    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
    return {
      format: 'AlexanderOSEncryptedBackup',
      schemaVersion: 1,
      appVersion: '11.6',
      exportedAt: new Date().toISOString(),
      kdf: { name: 'PBKDF2', iterations: 250000, hash: 'SHA-256', salt: bytesToBase64(salt) },
      cipher: { name: 'AES-GCM', iv: bytesToBase64(iv) },
      ciphertext: bytesToBase64(ciphertext)
    };
  }

  async function decryptBackupPayload(wrapper, password) {
    if (wrapper?.format !== 'AlexanderOSEncryptedBackup') throw new Error('Not encrypted backup');
    const salt = base64ToBytes(wrapper.kdf?.salt || '');
    const iv = base64ToBytes(wrapper.cipher?.iv || '');
    const key = await deriveBackupKey(password, salt);
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, base64ToBytes(wrapper.ciphertext || ''));
    return JSON.parse(new TextDecoder().decode(plaintext));
  }

  async function exportEncryptedData() {
    if (!globalThis.crypto?.subtle) { alert('Защищённый экспорт доступен только через HTTPS в современном браузере.'); return; }
    const password = prompt('Придумай пароль для резервной копии. Минимум 8 символов.');
    if (password === null) return;
    if (password.length < 8) {
      alert('Пароль должен содержать минимум 8 символов.');
      return;
    }
    const repeat = prompt('Повтори пароль резервной копии.');
    if (repeat !== password) {
      alert('Пароли не совпадают.');
      return;
    }
    try {
      state.profile.lastBackup = todayISO();
      saveState({ snapshot: false });
      const encrypted = await encryptBackupPayload(createBackupPayload(state), password);
      await shareOrDownloadFile(`alexander-os-secure-${todayISO()}.aos`, JSON.stringify(encrypted), 'application/octet-stream');
      if (currentScreen === 'settings') renderSettings();
      toast('Защищённая копия создана');
    } catch (error) {
      console.error(error);
      alert('Не удалось создать защищённую копию на этом устройстве.');
    }
  }

  function createBackupPayload(sourceState = state) {
    return {
      format: 'AlexanderOSBackup',
      schemaVersion: 1,
      appVersion: '11.6',
      exportedAt: new Date().toISOString(),
      data: clone(sourceState)
    };
  }

  function extractBackupData(parsed) {
    if (parsed?.format === 'AlexanderOSBackup' && parsed?.data && typeof parsed.data === 'object') return parsed.data;
    if (parsed && typeof parsed === 'object' && (parsed.profile || parsed.tasks || parsed.transactions)) return parsed;
    throw new Error('Unsupported backup format');
  }

  function validateBackupData(data) {
    if (!data || typeof data !== 'object') return false;
    const requiredArrays = ['tasks', 'accounts', 'transactions', 'obligations', 'projects', 'goals', 'habits', 'weeklyReviews', 'noteFolders', 'notes', 'snapshots'];
    const optionalArrays = ['history', 'trash', 'recurringRules', 'customExpenseCategories', 'workoutLogs', 'workoutFavorites'];
    if (!data.profile || typeof data.profile !== 'object') return false;
    return requiredArrays.every(key => Array.isArray(data[key])) && optionalArrays.every(key => data[key] === undefined || Array.isArray(data[key]));
  }

  function backupSummary(data) {
    return `${data.tasks.length} задач, ${data.transactions.length} операций, ${data.projects.length} проектов, ${data.goals.length} целей, ${data.notes.length} заметок, ${(data.customExpenseCategories || []).length} своих категорий, ${(data.workoutLogs || []).length} тренировок, ${(data.workoutFavorites || []).length} избранных видео`;
  }

  async function exportData() {
    state.profile.lastBackup = todayISO();
    saveState({ snapshot: false });
    const payload = createBackupPayload(state);
    await shareOrDownloadFile(`alexander-os-full-backup-${todayISO()}.json`, JSON.stringify(payload, null, 2), 'application/json');
    if (currentScreen === 'settings') renderSettings();
    toast('Полная резервная копия создана');
  }

  function reportList(items, formatter, emptyText = 'Нет данных') {
    return items.length ? items.map(formatter).join('\n') : `- ${emptyText}`;
  }

  function createChatGPTReport() {
    const analytics = getFinanceAnalytics();
    const currentTasks = taskWeekStats(new Date(), true);
    const previousTasks = taskWeekStats(addDays(new Date(), -7), true);
    const currentHabits = habitWeekStats(new Date(), true);
    const previousHabits = habitWeekStats(addDays(new Date(), -7), true);
    const insights = systemInsights();
    const overdueTasks = state.tasks.filter(task => task.status !== 'done' && task.due && task.due < todayISO());
    const openTasks = state.tasks.filter(task => task.status !== 'done').sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
    const recentTransactions = state.transactions.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 200);
    const monthSeries = monthlyMoneySeries(6);
    const generatedAt = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' }).format(new Date());

    return `# Alexander OS - данные для анализа в ChatGPT

Сформировано: ${generatedAt}
Период актуальности: данные на ${longDateText(todayISO())}

## Задача для ChatGPT

Проанализируй мои данные как персональный стратег по финансам, доходу, маркетингу, дисциплине и проектам. Не пересказывай цифры. Найди слабые места, противоречия, риски и точки роста. Дай:
1. Главные 5 выводов.
2. Где я теряю деньги и время.
3. Какие решения принять на этой неделе.
4. Какие расходы сократить без ущерба целям.
5. Как увеличить доход и капитал.
6. Какие задачи, проекты и привычки требуют внимания.
7. Конкретный план на 7 и 30 дней.

## Профиль и цели

- Имя: ${state.profile.name || 'Не указано'}
- Цель капитала: ${money(state.profile.capitalTarget)}
- Цель дохода в месяц: ${money(getIncomeTargetForMonth())}
- Цель подушки: ${money(state.profile.cushionTarget)}
- Лимит расходов на текущий месяц: ${analytics.expenseLimit > 0 ? money(analytics.expenseLimit) : 'не задан'}

## Финансовая сводка

- Общий капитал: ${money(analytics.capital)}
- Активы: ${money(analytics.assets)}
- Долги: ${money(analytics.debt)}
- Финансовая подушка: ${money(analytics.cushion)}
- Ликвидно: ${money(analytics.liquid)}
- Свободный остаток за вычетом подушки и ближайших платежей: ${money(analytics.freeBalance)}
- Доход за текущий месяц: ${money(analytics.monthIncome)}
- Расход за текущий месяц: ${money(analytics.monthExpense)}
- Чистый поток месяца: ${money(analytics.monthBalance)}
- Процент сбережений: ${analytics.savingsRate}%
- Расход за текущую неделю: ${money(analytics.weekExpense)}
- Прогноз расходов до конца месяца: ${money(analytics.projectedExpense)}
- Остаток лимита расходов: ${money(analytics.remainingLimit)}
- Необязательные расходы месяца: ${money(analytics.optionalExpense)}

### Динамика за 6 месяцев
${reportList(monthSeries, row => `- ${row.label}: доход ${money(row.income)}, расход ${money(row.expense)}, чистый поток ${money(row.net)}`)}

### Счета
${reportList(state.accounts, account => `- ${account.name}: ${money(account.balance)} (${accountTypeText(account.type)})${account.isDefault ? ', основной' : ''}`)}

### Категории расходов текущего месяца
${reportList(analytics.categoryRows, row => `- ${row.label}: ${money(row.amount)} (${analytics.monthExpense ? Math.round(row.amount / analytics.monthExpense * 100) : 0}% расходов)`)}

### Открытые обязательства
${reportList(openObligations(), item => `- ${item.title}: ${money(item.amount)}, тип ${obligationTypeText(item.type)}, срок ${longDateText(item.dueDate)}, статус ${item.status}`)}

### Последние операции (до 200)
${reportList(recentTransactions, tx => `- ${tx.date}: ${tx.type === 'income' ? 'доход' : 'расход'} ${money(tx.amount)} - ${tx.title}; категория ${categoryLabel(tx.category)}; ${tx.notes || 'без комментария'}`)}

## Задачи и исполнение

- Выполнение задач текущей недели: ${currentTasks.rate}% (${currentTasks.completed} из ${currentTasks.total})
- Выполнение прошлой недели: ${previousTasks.rate}%
- Открытых задач: ${openTasks.length}
- Просроченных задач: ${overdueTasks.length}

### Открытые задачи
${reportList(openTasks.slice(0, 100), task => `- [${task.priority}] ${task.title}; статус ${taskStatusText(task.status)}; срок ${longDateText(task.due)}${task.dueTime ? ` ${task.dueTime}` : ''}; проект ${state.projects.find(project => project.id === task.projectId)?.name || task.project || 'не указан'}; ${task.notes || 'без комментария'}`)}

## Проекты и клиенты

${reportList(state.projects, project => `- ${project.name}: тип ${projectTypeText(project.type)}, статус ${projectStatusText(project.status)}, ожидаемый доход ${money(project.value)}, оплата ${paymentStatusText(project.paymentStatus)}, следующий шаг: ${project.next || 'не указан'}, заметки: ${project.notes || 'нет'}`)}

## База мыслей и идей

${reportList(state.notes.slice().sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||'')), note => `- [${state.noteFolders.find(folder => folder.id === note.folderId)?.name || 'Без папки'}] ${note.title} (${longDateText((note.updatedAt || note.createdAt || '').slice(0,10))}): ${note.body || 'без текста'}${note.tags ? `; теги: ${note.tags}` : ''}`)}

## Цели

${reportList(state.goals, goal => { const current = goalCurrent(goal); const percent = Math.round(current / Math.max(1, Number(goal.target || 1)) * 100); return `- ${goal.title}: ${numberText(current)}${goal.unit ? ` ${goal.unit}` : ''} из ${numberText(goal.target)}${goal.unit ? ` ${goal.unit}` : ''} (${percent}%), срок ${longDateText(goal.deadline)}, следующий шаг: ${goal.nextAction || 'не указан'}`; })}

## Привычки и дисциплина

- Выполнение привычек текущей недели: ${currentHabits.rate}% (${currentHabits.completed} из ${currentHabits.planned})
- Выполнение прошлой недели: ${previousHabits.rate}%
${reportList(state.habits, habit => `- ${habit.title}: месяц ${habitMonthPercent(habit)}%, серия ${habitStreak(habit)} дней, цель ${habit.targetPerWeek} раз в неделю`)}

## Тренировки и восстановление

- Рост: ${state.workoutProfile?.height || 'не указан'} см
- Возраст: ${state.workoutProfile?.age || 'не указан'}
- Вес: ${state.workoutProfile?.weight || 'не указан'} кг
- Цель: ${workoutGoalLabel(state.workoutProfile?.goal || 'health')}
- Уровень: ${workoutLevelLabel(state.workoutProfile?.level || 'beginner')}
- План: ${state.workoutProfile?.days || 3} тренировок в неделю

### Журнал тренировок

${reportList(state.workoutLogs.slice().sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,30), log => `- ${longDateText(log.date)}: ${log.type}, ${log.duration} минут, нагрузка ${log.effort}/5; ${log.notes || 'без комментария'}`)}

## Регулярные операции

${reportList(state.recurringRules, rule => `- ${rule.title}: ${rule.type === 'income' ? 'доход' : 'расход'} ${money(rule.amount)}, каждый месяц ${rule.day}-го числа, категория ${categoryLabel(rule.category)}`)}

## Автоматические выводы Alexander OS

${reportList(insights, item => `- ${item.text}`)}

## Недельные разборы

${reportList(state.weeklyReviews.slice().sort((a, b) => (b.weekStart || '').localeCompare(a.weekStart || '')).slice(0, 12), review => `- Неделя с ${longDateText(review.weekStart)}: заработано ${money(review.income)}, отложено ${money(review.saved)}; результаты: ${review.wins || 'не указаны'}; ошибки: ${review.failures || 'не указаны'}; потери времени: ${review.timeLeaks || 'не указаны'}; вывод: ${review.lesson || 'не указан'}; приоритеты: ${review.priorities || 'не указаны'}`)}

## Полные данные приложения в JSON

\`\`\`json
${JSON.stringify(state, null, 2)}
\`\`\`
`;
  }

  async function exportChatGPTData() {
    const report = createChatGPTReport();
    const exported = await shareOrDownloadFile(`alexander-os-chatgpt-${todayISO()}.md`, report, 'text/markdown');
    if (!exported) return;
    state.profile.lastChatGPTExport = todayISO();
    saveState();
    if (currentScreen === 'settings') renderSettings();
    toast('Отчёт подготовлен. Прикрепи файл в чате управляющего.');
  }

  async function importData(event) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      let parsed = JSON.parse(await file.text());
      if (parsed?.format === 'AlexanderOSEncryptedBackup') {
        const password = prompt('Введите пароль защищённой резервной копии.');
        if (password === null) return;
        try {
          parsed = await decryptBackupPayload(parsed, password);
        } catch (error) {
          throw new Error('Wrong password or damaged encrypted backup');
        }
      }
      const backupData = extractBackupData(parsed);
      if (!validateBackupData(backupData)) throw new Error('Backup validation failed');
      const summary = backupSummary(backupData);
      const confirmed = confirm(`Импорт полностью заменит текущие данные приложения.\n\nВ файле: ${summary}.\n\nПродолжить?`);
      if (!confirmed) return;

      const previous = state;
      if (!safeStorage.setItem('alexander_os_pre_import_backup', JSON.stringify(createBackupPayload(previous)))) {
        throw new Error('Не удалось создать резервную копию перед импортом.');
      }
      state = normalizeState(clone(backupData));
      state.version = 14.3;
      if (!safeStorage.setItem(STORAGE_KEY, JSON.stringify(state))) {
        state = previous;
        throw new Error('Не удалось сохранить импорт. Предыдущие данные остаются на устройстве.');
      }
      lastPersistedState = safeStorage.getItem(STORAGE_KEY);
      financeSelectedMonth = `${new Date().getFullYear()}-${pad(new Date().getMonth() + 1)}`;
      applyTheme();
      render();
      toast(`Восстановлено: ${summary}`);
    } catch (error) {
      console.error(error);
      alert(error?.message?.includes('Wrong password') ? 'Неверный пароль или файл повреждён.' : error?.message?.startsWith('Не удалось') ? error.message : 'Не удалось импортировать файл. Выбери JSON или .aos, скачанный через «Экспорт данных» в Alexander OS.');
    } finally {
      input.value = '';
    }
  }

  $('#profileSettingsTrigger')?.addEventListener('click', openSettingsModal);

  $$('.nav-item[data-screen]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.screen === 'growth') goalView = 'goals';
    switchScreen(button.dataset.screen);
  }));

  modalForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!modal.open || !modalAction || !modalForm.reportValidity()) return;
    try {
      const ok = modalAction?.(modalForm);
      if (ok === false) return;
      if (ok !== 'persisted-operation') saveState();
      closeModal();
      render();
      if (!window.AlexanderSheetsConsumeNotice?.()) toast(ok === 'persisted-operation' ? 'Сохранено на устройстве' : 'Сохранено');
    } catch (error) {
      console.error(error);
      alert('Не удалось сохранить запись. Проверь данные.');
    }
  });

  $('#modalClose').addEventListener('click', closeModal);
  $('#modalCancel').addEventListener('click', closeModal);
  modal.addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
  modal.addEventListener('click', event => { if (event.target === modal) closeModal(); });

  function handleGlobalAdd() {
    if (currentScreen === 'finance') {
      if (financeTab === 'accounts') return openAccountModal();
      if (financeTab === 'obligations') return openObligationModal();
      return openHomeOperation('expense');
    }
    if (currentScreen === 'growth') return ['wish','dream'].includes(goalView) ? openLifeModal(null,goalView) : openGoalModal();
    if (currentScreen === 'life') return openLifeModal();
    return openGlobalAdd();
  }
  $('#globalAdd').addEventListener('click', handleGlobalAdd);
  $('#a2Notifications').addEventListener('click', () => {
    const info = window.AlexanderSheetsStatus?.();
    openModal('Уведомления',info?.error ? '<p>Проверь состояние Google в разделе AI.</p>' : '<p>Новых уведомлений нет</p>',null,{hideActions:true});
  });
  $('#floatingAdd')?.addEventListener('click', handleGlobalAdd);

  const floatingAddScreens = new Set(['projects']);
  let floatingVisible = false;
  let floatingFrame = 0;
  let floatingShowAt = Number.POSITIVE_INFINITY;
  let floatingHideAt = 0;

  function floatingContentBlocks() {
    const isExcluded = node => node instanceof HTMLElement && node.matches('.tabs, .filter-row, .task-search-row, .toolbar-card, .life-page-head');
    const isBlock = node => {
      if (!(node instanceof HTMLElement) || node.hidden || node.offsetHeight < 18 || isExcluded(node)) return false;
      return node.matches('section, article, button, .card, .empty-state, [class*="-grid"]');
    };
    const blocks = [];
    [...app.children].forEach(node => {
      if (isExcluded(node)) return;
      if (isBlock(node)) { blocks.push(node); return; }
      [...node.children].filter(child => !isExcluded(child) && isBlock(child)).forEach(child => blocks.push(child));
    });
    return [...new Set(blocks)];
  }

  function setFloatingAddVisible(visible) {
    const floating = $('#floatingAdd');
    if (!floating || floatingVisible === Boolean(visible)) return;
    floatingVisible = Boolean(visible);
    floating.classList.toggle('visible', floatingVisible);
    floating.setAttribute('aria-hidden', floatingVisible ? 'false' : 'true');
    floating.tabIndex = floatingVisible ? 0 : -1;
  }

  function recalculateFloatingAddThresholds() {
    floatingShowAt = Number.POSITIVE_INFINITY;
    floatingHideAt = 0;
    if (!floatingAddScreens.has(currentScreen)) {
      setFloatingAddVisible(false);
      return;
    }
    const blocks = floatingContentBlocks();
    if (!blocks.length) {
      setFloatingAddVisible(false);
      return;
    }
    const y = window.scrollY || document.documentElement.scrollTop || 0;
    const viewport = Math.max(1, window.innerHeight);
    const absoluteTop = node => y + node.getBoundingClientRect().top;
    const lastBlock = blocks.at(-1);
    floatingShowAt = Math.max(80, absoluteTop(lastBlock) - viewport * 0.90);
    const hideIndex = blocks.length >= 5 ? 2 : Math.max(0, blocks.length - 3);
    const hideBlock = blocks[hideIndex];
    const topbarHeight = document.querySelector('.topbar')?.offsetHeight || 76;
    floatingHideAt = Math.max(40, absoluteTop(hideBlock) - topbarHeight - 18);
    floatingHideAt = Math.min(floatingHideAt, Math.max(40, floatingShowAt - 48));
  }

  function updateFloatingAddVisibility() {
    if (floatingFrame) return;
    floatingFrame = requestAnimationFrame(() => {
      floatingFrame = 0;
      if (!floatingAddScreens.has(currentScreen)) {
        setFloatingAddVisible(false);
        return;
      }
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      if (!floatingVisible && y >= floatingShowAt) setFloatingAddVisible(true);
      else if (floatingVisible && y <= floatingHideAt) setFloatingAddVisible(false);
    });
  }

  window.addEventListener('scroll', updateFloatingAddVisibility, { passive: true });
  window.addEventListener('resize', () => {
    recalculateFloatingAddThresholds();
    updateFloatingAddVisibility();
  }, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(() => {
    recalculateFloatingAddThresholds();
    updateFloatingAddVisibility();
  }, 140), { passive: true });

  unlockFaceIdButton?.addEventListener('click', unlockWithFaceId);
  unlockPinForm?.addEventListener('submit', event => {
    event.preventDefault();
    verifyPin(unlockPinInput.value);
  });
  ['pointerdown', 'keydown', 'touchstart'].forEach(eventName => document.addEventListener(eventName, () => { if (!appLocked) lastActivityAt = Date.now(); }, { passive: true }));

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
      try {
        const registration = await navigator.serviceWorker.register('./sw.js?v=2.0-finance-periods');
        await registration.update();
        checkTaskReminders();
      } catch (error) { console.error(error); }
    });

  }
  setInterval(checkTaskReminders, 60000);
  setInterval(() => {
    const minutes = Number(state.profile.autoLockMinutes || 0);
    if (!appLocked && minutes > 0 && (security.pinEnabled || security.faceIdEnabled) && Date.now() - lastActivityAt >= minutes * 60000) lockApp('Приложение заблокировано из-за бездействия.');
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (state.profile.lockOnBackground !== false && (security.pinEnabled || security.faceIdEnabled)) lockApp('Приложение заблокировано после сворачивания.');
    } else {
      checkTaskReminders();
      if (appLocked && security.faceIdEnabled) {
        clearTimeout(faceAutoTimer);
        faceAutoTimer = setTimeout(() => unlockWithFaceId({ automatic: true }), 260);
      } else if (appLocked && security.pinEnabled) {
        setTimeout(() => unlockPinInput?.focus(), 120);
      }
    }
  });


  // Presentation for the four primary screens. Existing forms and ledger remain the write path.
  const redesign = {
    capital: 'net', query: '', operation: 'all', operationLimit: 40, goalFilter: 'all', archive: 'all',
    forecast: '3', period:'month', from:'', to:'', group:'auto', category:''
  };
  const esc = escapeHtml;
  // Compact previews only. Full source text remains in the detail view and Sheets.
  function rCompactText(value,limit=55) {
    const text=String(value??'').replace(/\s+/gu,' ').trim();
    if(text.length<=limit)return text;
    const prefix=text.slice(0,limit-1);
    const boundary=prefix.lastIndexOf(' ');
    return (boundary>limit*.55?prefix.slice(0,boundary):prefix).replace(/[ ,;:.]+$/u,'')+'…';
  }
  const rPreview = (value,limit=55) => esc(rCompactText(value,limit));
  const rIcon = (name, label = '') => '<span class="a2-tile" aria-hidden="true">' + uiIcon(name) + label + '</span>';
  const rEmpty = text => '<p class="a2-empty">' + esc(text) + '</p>';
  const rCard = (content, css = '') => '<section class="a2-card ' + css + '">' + content + '</section>';
  const rButton = (id, text, icon = 'plus', cls = 'a2-action') => `<button type="button" class="${cls}" id="${id}">${uiIcon(icon)}${esc(text)}</button>`;
  const rRow = (left, middle, right, attributes = '') => `<button type="button" class="a2-card a2-row" ${attributes}>${left}<span class="a2-row-body">${middle}</span>${right}</button>`;
  const rSegments = (name, entries, active, extra = '') => `<div class="a2-segments ${extra}" role="group">${entries.map(([key,label]) => `<button type="button" data-${name}="${key}" aria-pressed="${active === key}">${label}</button>`).join('')}</div>`;
  const rHead = (title, subtitle) => `<div class="a2-heading"><h1>${title}</h1><p>${subtitle}</p></div>`;
  const rValue = (label,value,icon = 'chart') => `<div class="a2-value"><span>${uiIcon(icon)}${label}</span><strong>${value}</strong></div>`;
  const rPercent = (current, target) => target > 0 && Number.isFinite(Number(current)) ? Math.round(current / target * 100) : null;
  const rClamp = value => Math.max(0, Math.min(100, value));
  const rProgress = (value, label = 'Прогресс') => value === null ? '' : `<progress class="a2-progress" max="100" value="${rClamp(value)}" aria-label="${label}"></progress>`;
  let rRingId = 0;
  const rRing = value => {
    const percent = rClamp(value ?? 0);
    const id = 'a2-ring-meter-' + (++rRingId);
    return `<div class="a2-ring" role="img" aria-label="${value === null ? 'Прогресс не определён' : 'Прогресс: ' + value + '%'}"><svg class="a2-ring-svg" viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="${id}" x1="0%" y1="0%" x2="65%" y2="100%"><stop stop-color="#9dff9d"/><stop offset=".4" stop-color="#45fda1"/><stop offset="1" stop-color="#00df79"/></linearGradient></defs><circle class="a2-ring-track" cx="50" cy="50" r="39" fill="none" stroke-width="10"/>${percent > 0 ? `<circle class="a2-ring-fill" cx="50" cy="50" r="39" pathLength="100" stroke="url(#${id})" stroke-width="10" fill="none" stroke-linecap="round" stroke-dasharray="${percent} 100" transform="rotate(-90 50 50)"/>` : ''}</svg><strong>${value === null ? '—' : value + '%'}</strong></div>`;
  };

  function rFinanceBounds(mode, now, first, customStart, customEnd){
  const day=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate());
  const shift=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
  const end=d=>new Date(d.getFullYear(),d.getMonth(),d.getDate(),23,59,59,999);
  const parse=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return null;const [y,m,d]=s.split('-').map(Number);const x=new Date(y,m-1,d);return x.getFullYear()===y&&x.getMonth()===m-1&&x.getDate()===d?x:null};
  const today=day(now), monday=shift(today,-((today.getDay()+6)%7)), month=new Date(today.getFullYear(),today.getMonth(),1);
  const count=(a,b)=>Math.round((Date.UTC(b.getFullYear(),b.getMonth(),b.getDate())-Date.UTC(a.getFullYear(),a.getMonth(),a.getDate()))/86400000)+1;
  let start=month,last=today,prevStart=null,prevLast=null;
  switch(mode){
    case 'today':start=today;break;
    case 'yesterday':start=last=shift(today,-1);break;
    case 'week':start=monday;break;
    case 'lastWeek':start=shift(monday,-7);last=shift(monday,-1);break;
    case 'lastMonth':start=new Date(month.getFullYear(),month.getMonth()-1,1);last=shift(month,-1);break;
    case 'year':start=new Date(today.getFullYear(),0,1);prevStart=new Date(today.getFullYear()-1,0,1);prevLast=new Date(today.getFullYear()-1,today.getMonth(),Math.min(today.getDate(),new Date(today.getFullYear()-1,today.getMonth()+1,0).getDate()));break;
    case 'all':start=parse(first)||today;if(start>today)start=today;break;
    case 'custom':start=parse(customStart)||today;last=parse(customEnd)||start;if(start>today)start=today;if(last>today)last=today;if(last<start)last=start;break;
  }
  const days=count(start,last);
  if(mode==='month'||mode==='lastMonth'){
    prevStart=new Date(start.getFullYear(),start.getMonth()-1,1);
    const prevMonthEnd=new Date(start.getFullYear(),start.getMonth(),0);
    prevLast=mode==='lastMonth'?prevMonthEnd:shift(prevStart,Math.min(days,prevMonthEnd.getDate())-1);
  }else if(mode!=='all'&&!prevStart){prevLast=shift(start,-1);prevStart=shift(start,-days);}
  // Current week compares the same weekdays of the previous week, not the preceding rolling days.
  if(mode==='week'){prevStart=shift(start,-7);prevLast=shift(prevStart,days-1);}
  return {start,end:end(last),days,prevStart,prevEnd:prevLast?end(prevLast):null};
}
  function rFinanceAggregate(rows,start,end){
  const totals={income:0,expense:0,count:0,categories:new Map(),daily:new Map()};
  for(const tx of rows){
    if(tx.date<start||tx.date>end||!['income','expense'].includes(tx.type))continue;
    const amount=Number(tx.amount);if(!Number.isFinite(amount))continue;
    totals[tx.type]+=amount;totals.count++;
    if(tx.type==='expense')totals.categories.set(tx.category,(totals.categories.get(tx.category)||0)+amount);
    if(!totals.daily.has(tx.date))totals.daily.set(tx.date,{income:0,expense:0});
    totals.daily.get(tx.date)[tx.type]+=amount;
  }
  return totals;
}
  const rFinancePeriods = [['today','Сегодня'],['yesterday','Вчера'],['week','Текущая неделя'],['lastWeek','Прошлая неделя'],['month','Текущий месяц'],['lastMonth','Прошлый месяц'],['year','Текущий год'],['all','Всё время'],['custom','Произвольный период']];
  const rRangeText=(s,e)=>localISO(s)===localISO(e)?dateText(localISO(s)):dateText(localISO(s))+' - '+dateText(localISO(e));
  function rSelectedFinance(){
    const dates=[...state.transactions,...(state.accountTransfers||[])].map(tx=>tx.date).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')).sort();
    const range=rFinanceBounds(redesign.period,new Date(),dates[0],redesign.from,redesign.to);
    const current=rFinanceAggregate(state.transactions,localISO(range.start),localISO(range.end));
    const previous=range.prevStart?rFinanceAggregate(state.transactions,localISO(range.prevStart),localISO(range.prevEnd)):null;
    const categoryRows=[...current.categories].map(([key,amount])=>({key,label:categoryLabel(key),amount})).sort((a,b)=>b.amount-a.amount);
    return {...range,monthStart:range.start,monthEnd:range.end,monthIncome:current.income,monthExpense:current.expense,monthBalance:current.income-current.expense,categoryRows,current,previous};
  }
  function rPeriod(a){
    return rCard('<label class="a2-fin-period">'+uiIcon('calendar')+'<select id="a2PeriodMode" aria-label="Период анализа">'+rFinancePeriods.map(([k,label])=>'<option value="'+k+'" '+(redesign.period===k?'selected':'')+'>'+label+'</option>').join('')+'</select></label><small class="a2-fin-range">'+esc(rRangeText(a.start,a.end))+'</small>'+(redesign.period==='custom'?'<div class="a2-fin-custom"><label>С<input id="a2DateFrom" type="date" max="'+todayISO()+'" value="'+localISO(a.start)+'"></label><label>По<input id="a2DateTo" type="date" max="'+todayISO()+'" value="'+localISO(a.end)+'"></label></div>':''),'a2-fin-period-card');
  }
  function rFinanceDrill(start,end,category=''){
    redesign.period='custom';redesign.from=start;redesign.to=end;redesign.category=category;
    redesign.operation='expense';redesign.query='';financeTab='operations';renderRedesignFinance();
  }
  function rFinanceBins(a){
    const mode=redesign.group==='auto'?(a.days<=31?'day':a.days<=93?'week':'month'):redesign.group;
    const result=[];
    for(let d=startOfDay(a.start);d<=a.end;){
      const next=mode==='month'?new Date(d.getFullYear(),d.getMonth()+1,1):mode==='week'?addDays(startOfWeek(d),7):addDays(d,1);
      const last=new Date(Math.min(endOfToday(addDays(next,-1)).getTime(),a.end.getTime()));
      const start=localISO(d),end=localISO(last);
      let income=0,expense=0;
      for(let x=d;x<=last;x=addDays(x,1)){const v=a.current.daily.get(localISO(x));income+=v?.income||0;expense+=v?.expense||0;}
      result.push({start,end,income,expense,label:mode==='month'?d.toLocaleDateString('ru-RU',{month:'short',year:'2-digit'}):d.toLocaleDateString('ru-RU',{day:'numeric',month:'numeric'})});
      d=next;
    }
    return result;
  }
  function rFinanceBars(a){
    const bins=rFinanceBins(a),max=Math.max(1,...bins.map(b=>Math.max(b.income,b.expense)));
    return '<div class="a2-fin-bars" role="group" aria-label="Динамика доходов и расходов">'+bins.map(b=>'<button type="button" class="a2-fin-bin" data-fin-start="'+b.start+'" data-fin-end="'+b.end+'" aria-label="'+esc(b.label+': расходы '+money(b.expense)+', доходы '+money(b.income))+'"><small>'+esc(money(b.expense))+'</small><span class="a2-fin-bar-pair"><i style="height:'+(b.expense/max*100)+'%"></i><i style="height:'+(b.income/max*100)+'%"></i></span><span>'+esc(b.label)+'</span></button>').join('')+'</div><small>Нажми на столбец, чтобы открыть расходы.</small>';
  }
  function rFinanceCompare(a){
    if(!a.previous||!a.previous.count)return rEmpty('Нет операций за предыдущий период');
    const p=a.previous,max=Math.max(a.monthExpense,p.expense,1);
    const bar=(label,amount,muted)=>'<div class="a2-fin-compare-row"><small>'+esc(label)+'</small><b>'+money(amount)+'</b><span><i style="width:'+(amount/max*100)+'%;'+(muted?'opacity:.45':'')+'"></i></span></div>';
    return '<small>'+esc(rRangeText(a.prevStart,a.prevEnd))+'</small>'+bar('Выбранный период',a.monthExpense,false)+bar('Предыдущий период',p.expense,true)+'<p>Расходы '+compareBadge(a.monthExpense,p.expense,true)+' · '+money(Math.abs(a.monthExpense-p.expense))+'</p><p>Доходы '+compareBadge(a.monthIncome,p.income)+'</p>';
  }
  function rFinanceForecast(){
    const now=new Date(),current=new Date(now.getFullYear(),now.getMonth(),1),history=[];
    for(let i=1;i<=3;i++){const start=new Date(current.getFullYear(),current.getMonth()-i,1),end=endOfMonth(start),v=rFinanceAggregate(state.transactions,localISO(start),localISO(end));if(v.income>0&&v.expense>0)history.push(v.income-v.expense);}
    if(history.length<2)return rEmpty('Нужны доходы и расходы минимум за 2 прошлых месяца');
    const forecast=history.reduce((s,v)=>s+v,0)/history.length;
    return '<strong class="a2-total">'+money(forecast)+'</strong><small>Средний чистый поток в месяц за '+history.length+' прошлых месяца. Оценка, не гарантия накоплений.</small>';
  }

  const rHeading = (title, detail = '') => `<div class="a2-section-head"><h2>${title}</h2>${detail}</div>`;
  const rBadge = text => `<span class="a2-badge">${esc(text)}</span>`;
  const rAmount = (amount, unit) => unit === '₽' ? money(amount) : rubleFormat.format(amount) + (unit ? ' ' + esc(unit) : '');

  function rChartPath(points) {
    return points.reduce((path, [x,y], index) => {
      if (!index) return `M ${x} ${y}`;
      const [previousX,previousY] = points[index - 1];
      const midpoint = (previousX + x) / 2;
      return path + ` C ${midpoint} ${previousY} ${midpoint} ${y} ${x} ${y}`;
    }, '');
  }

  function rLine(series, key) {
    if (series.length < 2 || series.some(row => row[key] === null || row[key] === '' || !Number.isFinite(Number(row[key])))) return rEmpty('Нет истории за период');
    const values = series.map(row => Number(row[key]));
    const min = Math.min(...values);
    const spread = Math.max(...values) - min || 1;
    const points = values.map((value,i) => [2 + 216 * i / (values.length-1),40 - 36 * (value-min) / spread]);
    const path = rChartPath(points);
    const [x,y] = points.at(-1);
    return `<div class="hero-sparkline"><svg viewBox="0 0 220 44" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="a2-capital-area" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".36"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path d="${path} L 218 44 H 2 Z" fill="url(#a2-capital-area)"/><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${x}" cy="${y}" r="2" fill="#bdffe8"/></svg></div>`;
  }

  function rCapitalHistory() {
    return (Array.isArray(state.snapshots) ? state.snapshots : [])
      .filter(row => row && typeof row.date === 'string' && parseISO(row.date) && row.date <= todayISO())
      .slice().sort((a,b) => a.date.localeCompare(b.date)).slice(-30);
  }

  function rCapitalCard(analytics, onHome) {
    const net = onHome && redesign.capital === 'net';
    return rCard(`<div class="a2-capital-head"><b>${onHome ? 'Капитал <button class="a2-home-info" id="a2CapitalInfo" type="button" aria-label="Как рассчитывается капитал">i</button>' : 'Общий капитал'}</b>${onHome ? rSegments('a2-capital', [['net','Чистый'],['gross','Общий']], redesign.capital) : rIcon('chart')}</div>
      <strong class="a2-total">${money(net ? analytics.capital : analytics.assets)}</strong>${rLine(rCapitalHistory(), net ? 'capital' : 'assets')}`,'a2-capital');
  }

  function renderRedesignHome() {
    const a = getFinanceAnalytics();
    const week = Array.from({length:7}, (_, i) => {
      const day = addDays(a.weekStart, i);
      return {label:['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][i], value: day > a.weekEnd ? null : sumTransactions('expense', day, endOfToday(day)), today: localISO(day) === todayISO()};
    });
    const max = Math.max(1,...week.map(day => day.value || 0));
    const reserveTarget = a.cushion < 150000 ? 150000 : a.cushion < 250000 ? 250000 : 300000;
    const reserve = rPercent(a.cushion, reserveTarget);
    const next = state.goals.filter(goal => !rIsCushionGoal(goal) && !rGoalDone(goal) && goal.deadline && goal.deadline >= todayISO()).sort((x,y) => x.deadline.localeCompare(y.deadline))[0];
    app.innerHTML = `<div class="a2-dashboard">
      <section class="a2-available"><svg class="a2-orbit" viewBox="0 0 300 300" aria-hidden="true" focusable="false"><defs><linearGradient id="a2-orbit-track" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#28453e"/><stop offset=".62" stop-color="#15352c"/><stop offset="1" stop-color="#04100c" stop-opacity="0"/></linearGradient><linearGradient id="a2-orbit-light" x1="0" y1="1" x2="0" y2="0"><stop stop-color="#063b27" stop-opacity=".18"/><stop offset=".28" stop-color="#00ab61"/><stop offset=".75" stop-color="#00f395"/><stop offset="1" stop-color="#75ffcb"/></linearGradient><radialGradient id="a2-orbit-center"><stop stop-color="#031410" stop-opacity=".92"/><stop offset="1" stop-color="#020b09" stop-opacity=".87"/></radialGradient></defs><circle cx="150" cy="150" r="138" fill="url(#a2-orbit-center)" stroke="url(#a2-orbit-track)" stroke-width="11"/><path class="a2-orbit-arc" d="M 48 243 A 138 138 0 0 1 185 16.5" fill="none" stroke="url(#a2-orbit-light)" stroke-width="11" stroke-linecap="round"/><circle class="a2-orbit-dot" cx="185" cy="16.5" r="6.6" fill="#9dffda"/></svg>${rIcon('wallet')}<p>Доступные деньги <button class="a2-home-info" id="a2AvailableInfo" type="button" aria-label="Как рассчитываются доступные деньги">i</button></p><strong>${money(a.freeBalance)}</strong><button id="a2AddOperation" class="a2-primary a2-add-operation" type="button" aria-label="Добавить операцию">${uiIcon('plus')}</button></section>
      ${rCapitalCard(a,true)}
      <div class="a2-two">${rCard(rValue('Доход за месяц',money(a.monthIncome),'layers'))}${rCard(rValue('Расходы сегодня',money(a.todayExpense),'wallet'))}</div>
      ${rCard(rHeading('Расходы за неделю',`<strong>${money(a.weekExpense)}</strong>`) + `<div class="a2-bars">${week.map(d => `<div class="${d.today ? 'today' : ''}" style="--size:${(d.value || 0)/max*100}%"><div class="a2-bar-plot"><small class="a2-bar-value">${d.value === null ? '' : shortMoney(d.value)}</small><span class="a2-bar-fill" aria-hidden="true"></span></div><small class="a2-bar-day">${d.label}</small></div>`).join('')}</div>`)}
      ${rCard(`<div><h2>${uiIcon('shield')} Финансовая подушка</h2><p><strong>${money(a.cushion)}</strong> <small>из ${money(reserveTarget)}</small></p>${rProgress(reserve,'Прогресс финансовой подушки')}</div>${rRing(reserve)}`,'a2-reserve')}
      ${next ? rRow(rIcon('target'),`<small>Ближайшая цель</small><strong>${esc(next.title)}</strong>`,uiIcon('arrow'), 'id="a2NearestGoal"') : ''}
      </div>`;
    $('#a2AddOperation').onclick = () => openHomeOperation('expense');
    $('#a2AvailableInfo').onclick = () => openModal('Доступные деньги','<p>Ликвидные средства за вычетом ликвидного резерва и предстоящих платежей.</p>',null,{hideActions:true});
    $('#a2CapitalInfo').onclick = () => openModal('Капитал','<p>Общий капитал - сумма остатков на счетах. Чистый капитал - общий капитал за вычетом задолженности.</p>',null,{hideActions:true});
    $('#a2NearestGoal')?.addEventListener('click', () => openGoalModal(next));
    $$('[data-a2-capital]').forEach(button => button.onclick = () => { redesign.capital = button.dataset.a2Capital; renderRedesignHome(); });
  }

  function rAccounts(a) {
    const accounts = state.accounts.slice().sort((x,y) => Number(Boolean(y.isDefault)) - Number(Boolean(x.isDefault)));
    return rHeading('Мои счета') + (accounts.map(account => {
      const icon = isCushionAccount(account) ? 'shield' : account.type === 'investment' ? 'trend' : /желани/i.test(account.name) ? 'gift' : 'wallet';
      const share = account.balance >= 0 && account.balance <= a.assets ? rPercent(account.balance, a.assets) : null;
      return rRow(rIcon(icon), `<strong>${esc(account.name)}</strong><small>${esc(isCushionAccount(account) ? 'Финансовая безопасность' : accountTypeText(account.type))}</small><span class="a2-share">${rProgress(share,'Доля счёта')}${share === null ? '' : `<small>${share}%</small>`}</span>`,`<b>${money(account.balance)}</b>${uiIcon('arrow')}`,`data-a2-account="${esc(account.id)}"`);
    }).join('') || rEmpty('Счетов пока нет')) + rButton('a2Transfer','Перевести между счетами','transfer');
  }

  function rOperations(a) {
    return rPeriod(a) + `<div class="a2-two">${rCard(rValue('Доходы',money(a.monthIncome),'layers'),'a2-accent')}${rCard(rValue('Расходы',money(a.monthExpense),'wallet'))}</div>
      <input id="a2Search" type="search" placeholder="Поиск операций" aria-label="Поиск операций" value="${esc(redesign.query)}">
      ${redesign.category ? '<button type="button" class="a2-action" id="a2ClearCategory">'+esc(categoryLabel(redesign.category))+' · Сбросить</button>' : ''}
      ${rHeading('Все операции',`<select id="a2OperationFilter" aria-label="Фильтр операций">${[['all','Фильтр'],['income','Доходы'],['expense','Расходы'],['transfer','Переводы']].map(([key,label]) => `<option value="${key}" ${key === redesign.operation ? 'selected' : ''}>${label}</option>`).join('')}</select>`)}
      <div id="a2OperationList"></div>`;
  }

  function rOperationList(a) {
    const accountNames = new Map(state.accounts.map(account => [account.id,account.name]));
    const accountName = id => accountNames.get(id) || '';
    const start = localISO(a.monthStart), end = localISO(a.monthEnd);
    const inPeriod = tx => tx.date >= start && tx.date <= end;
    const selected = redesign.operation;
    const query = redesign.query.trim().toLocaleLowerCase('ru');
    const transactions = selected === 'transfer' ? [] : state.transactions
      .filter(tx => inPeriod(tx) && (selected === 'all' || selected === tx.type) && (!redesign.category || (tx.type==='expense' && tx.category===redesign.category)))
      .map(tx => ({...tx,account:accountName(tx.accountId),label:categoryLabel(tx.category)}));
    const transfers = !redesign.category && (selected === 'all' || selected === 'transfer') ? (state.accountTransfers || [])
      .filter(inPeriod).map(tx => ({...tx,type:'transfer',title:tx.note || 'Перевод между счетами',
        account:[accountName(tx.fromAccountId) || tx.fromName,accountName(tx.toAccountId) || tx.toName].filter(Boolean).join(' → ')})) : [];
    const source = [...transactions,...transfers]
      .filter(tx => !query || `${tx.title || ''} ${tx.label || ''} ${tx.account}`.toLocaleLowerCase('ru').includes(query))
      .sort((x,y) => y.date.localeCompare(x.date) || String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
    const dayTotals=new Map();
    for(const tx of source)if(tx.type==='expense')dayTotals.set(tx.date,(dayTotals.get(tx.date)||0)+Number(tx.amount||0));
    const groups = new Map();
    for (const tx of source.slice(0,redesign.operationLimit)) {
      if (!groups.has(tx.date)) groups.set(tx.date, []);
      groups.get(tx.date).push(tx);
    }
    $('#a2OperationList').innerHTML = source.length ? Array.from(groups, ([date,rows]) => `<h3 class="a2-date">${date === todayISO() ? 'Сегодня, ' : ''}${esc(dateText(date))}<span>${dayTotals.has(date)?'−'+money(dayTotals.get(date)):''}</span></h3>${rows.map(tx => {
      const icon = tx.type === 'transfer' ? 'transfer' : tx.type === 'income' ? 'layers' : /продукт|покуп/i.test(tx.label) ? 'bag' : 'wallet';
      const sign = {expense:'−',income:'+'}[tx.type] || '';
      return rRow(rIcon(icon),`<strong>${esc(tx.title || tx.label || 'Операция')}</strong><small>${esc(tx.account)}</small>`,`<b class="${tx.type === 'income' ? 'a2-green' : ''}">${sign}${money(tx.amount)}</b>`,`data-a2-operation="${esc(tx.id)}" data-type="${tx.type}"`);
    }).join('')}`).join('') : rEmpty('Операций за выбранный период нет');
    if (source.length > redesign.operationLimit) {
      $('#a2OperationList').insertAdjacentHTML('beforeend',rButton('a2MoreOperations','Показать ещё','plus'));
      $('#a2MoreOperations').onclick = () => {
        redesign.operationLimit += 40;
        rOperationList(a);
      };
    }
    $$('[data-a2-operation]').forEach(button => button.onclick = () => {
      const id = button.dataset.a2Operation;
      if (button.dataset.type !== 'transfer') {
        const tx = state.transactions.find(item => item.id === id);
        if (!tx) return;
        openTransactionModal(tx);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn secondary';
        remove.textContent = 'Удалить операцию';
        remove.onclick = () => { closeModal(); deleteTransaction(id); };
        modalBody.append(remove);
        return;
      }
      const tx = state.accountTransfers.find(item => item.id === id);
      if (tx) openModal('Перевод между счетами',`<p>${esc(tx.note || '')}</p><p>${esc([accountName(tx.fromAccountId) || tx.fromName,accountName(tx.toAccountId) || tx.toName].filter(Boolean).join(' → '))}</p><p>${money(tx.amount)} · ${esc(dateText(tx.date))}</p>`,null,{hideActions:true});
    });
  }


  function rAnalytics(a) {
    const colors=['#09efa3','#0fbc89','#4decc1','#41a89b','#1a6d62','#85ffdb'];
    let offset=0;
    const categories=a.categoryRows.filter(row=>row.amount>0);
    const gradients=categories.map((row,i)=>{const end=offset+row.amount/a.monthExpense*100;const range=colors[i%colors.length]+' '+offset+'% '+end+'%';offset=end;return range;});
    const metrics='<div class="a2-two">'+rCard(rValue('Доходы',money(a.monthIncome),'layers'),'a2-accent')+rCard(rValue('Расходы',money(a.monthExpense),'wallet'))+rCard(rValue('Чистый поток',money(a.monthBalance)))+rCard(rValue('В среднем за день',money(a.monthExpense/a.days)))+'</div>';
    const categoryPanel=categories.length?'<div class="a2-categories"><div class="a2-donut" style="--slices:'+gradients.join(',')+'"><strong>'+money(a.monthExpense)+'</strong><small>Всего расходов</small></div><ul>'+categories.map((row,i)=>'<li><i style="background:'+colors[i%colors.length]+'"></i><button type="button" class="a2-fin-cat" data-fin-category="'+esc(row.key)+'">'+esc(row.label)+'</button><b>'+money(row.amount)+'</b><small>'+rPercent(row.amount,a.monthExpense)+'%</small></li>').join('')+'</ul></div>':rEmpty('Расходов за этот период нет');
    const top=categories[0];
    const analysis=top?'<p>Больше всего: <b>'+esc(top.label)+'</b> · '+money(top.amount)+' ('+rPercent(top.amount,a.monthExpense)+'%).</p><p>Средний расход: <b>'+money(a.monthExpense/a.days)+'</b> в день.</p>':rEmpty('Нет расходов для анализа');
    return rPeriod(a)+metrics+rCard(rHeading('Динамика доходов и расходов')+rSegments('fin-group',[['auto','Авто'],['day','Дни'],['week','Недели'],['month','Месяцы']],redesign.group)+'<small class="a2-fin-legend">● Расходы <b>● Доходы</b></small>'+rFinanceBars(a))+rCard(rHeading('Расходы по категориям')+categoryPanel)+rCard(rHeading('Сравнение с предыдущим периодом')+rFinanceCompare(a))+rCard(rHeading('Финансовый анализ')+analysis)+rCard(rHeading('Прогноз накоплений')+rFinanceForecast());
  }

  function rFlowChart(bins) {
    if (!bins.some(row => row.income || row.expense)) return rEmpty('Нет операций для графика');
    const max = Math.max(...bins.flatMap(row => [row.income,row.expense]),1);
    const x = i => 30 + i * 350 / Math.max(1,bins.length-1);
    const y = value => 112 - value / max * 96;
    const series = (key,color) => {
      const points = bins.map((b,i) => [x(i),y(b[key])]);
      const path = rChartPath(points);
      const gradient = `a2-area-${key}`;
      return `<defs><linearGradient id="${gradient}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".29"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${path} L ${x(bins.length-1)} 112 H 30 Z" fill="url(#${gradient})"/><path class="a2-chart-line" d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>${points.map(([px,py],i) => (i === points.length-1 || i % Math.max(1,Math.ceil(points.length/5)) === 0) ? `<circle cx="${px}" cy="${py}" r="2.3" fill="${color}"/>` : '').join('')}`;
    };
    return `<svg class="a2-flow" viewBox="0 0 400 138" role="img" aria-label="Накопительные доходы и расходы по дням месяца">${[16,48,80,112].map((h,i) => `<path d="M30 ${h}H390" stroke="#19332b"/><text x="0" y="${h+3}">${shortMoney(max*(3-i)/3)}</text>`).join('')}${series('expense','#adc9c2')}${series('income','#35fbbb')}${bins.map((b,i) => i === bins.length-1 || i % Math.max(1,Math.ceil(bins.length/5)) === 0 && i < bins.length-2 ? `<text x="${x(i)}" y="132" text-anchor="middle">${b.label}</text>` : '').join('')}</svg>`;
  }

  function rDebts() {
    const debts = openObligations('debt');
    const original = debts.length && debts.every(debt => Number(debt.initialAmount) >= Number(debt.amount)) ? sum(debts.map(debt => debt.initialAmount)) : 0;
    const remaining = sum(debts.map(debt => debt.amount));
    const paid = rPercent(original-remaining,original);
    const details = debts.map(debt => {
      const progress = Number(debt.initialAmount) >= Number(debt.amount) ? rPercent(Number(debt.initialAmount)-Number(debt.amount),Number(debt.initialAmount)) : null;
      return `<section class="a2-card a2-debt"><button type="button" class="a2-debt-title edit-obligation" data-id="${esc(debt.id)}">${rIcon('card')}<strong>${esc(debt.title)}</strong><b>${money(debt.amount)}</b>${uiIcon('arrow')}</button>${rProgress(progress,'Погашено')}${progress === null ? '' : rBadge(progress + '%')}
        <div class="a2-two"><div><small>Следующий платёж</small><b>${debt.dueDate ? esc(dateText(debt.dueDate)) : 'Дата не указана'}</b></div><div><small>Обязательный платёж</small><b>${Number(debt.monthlyPayment) > 0 ? money(debt.monthlyPayment) : 'Сумма не указана'}</b></div></div></section>`;
    }).join('');
    const plan = debts.length && debts.every(debt => parseISO(debt.payoffDate)) ? debts.map(debt => debt.payoffDate).sort().at(-1) : '';
    return rCard(`${rRing(paid)}<div><small>Остаток задолженности</small><strong class="a2-total">${money(remaining)}</strong>${original ? `<p>Было: ${money(original)}</p>${rProgress(paid,'Погашено')}` : rEmpty('Исходная сумма не указана')}</div>`,'a2-reserve a2-debt-summary') +
      rHeading('Мои кредиты',rBadge(debts.length + ' активных')) + (details || rEmpty('Активных кредитов нет')) + rCard(`<h2>${uiIcon('check')} План погашения</h2><p>${plan ? esc(dateText(plan)) : 'Срок полного погашения не указан'}</p>`) +
      `<details class="a2-card"><summary>Управление обязательствами</summary>${renderFinanceObligations(getFinanceAnalytics())}</details>`;
  }

  function renderRedesignFinance() {
    const a = ['operations','overview'].includes(financeTab)?rSelectedFinance():getFinanceAnalytics(financeSelectedMonth);
    const tabs = [['accounts','Счета'],['operations','Операции'],['overview','Аналитика'],['obligations','Долги']];
    const content = {accounts:rAccounts,operations:rOperations,overview:rAnalytics,obligations:rDebts};
    app.innerHTML = rHead('Финансы','Счета, операции и долги') +
      (financeTab === 'accounts' ? rCapitalCard(a,false) : '') + rSegments('a2-finance',tabs,financeTab) + content[financeTab](a);
    $$('[data-a2-finance]').forEach(button => button.onclick = () => {
      if (financeTab === button.dataset.a2Finance) return;
      financeTab = button.dataset.a2Finance;
      renderRedesignFinance();
    });

    $('#a2PeriodMode')?.addEventListener('change',event=>{
      redesign.from=localISO(a.start);redesign.to=localISO(a.end);redesign.period=event.target.value;redesign.category='';renderRedesignFinance();
    });
    $('#a2DateFrom')?.addEventListener('change',event=>{if(!event.target.value)return;redesign.from=event.target.value;redesign.to=redesign.to||localISO(a.end);if(redesign.to<redesign.from)redesign.to=redesign.from;renderRedesignFinance();});
    $('#a2DateTo')?.addEventListener('change',event=>{if(!event.target.value)return;redesign.to=event.target.value;redesign.from=redesign.from||localISO(a.start);if(redesign.from>redesign.to)redesign.from=redesign.to;renderRedesignFinance();});
    $$('[data-fin-group]').forEach(button=>button.onclick=()=>{redesign.group=button.dataset.finGroup;renderRedesignFinance();});
    $$('[data-fin-start]').forEach(button=>button.onclick=()=>rFinanceDrill(button.dataset.finStart,button.dataset.finEnd));
    $$('[data-fin-category]').forEach(button=>button.onclick=()=>rFinanceDrill(localISO(a.start),localISO(a.end),button.dataset.finCategory));
    $('#a2ClearCategory')?.addEventListener('click',()=>{redesign.category='';renderRedesignFinance();});
    $('#a2Transfer')?.addEventListener('click', () => openHomeOperation('transfer'));
    $$('[data-a2-account]').forEach(button => button.onclick = () => {
      const account = state.accounts.find(item => item.id === button.dataset.a2Account);
      openAccountModal(account);
      if (account) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn secondary';
        remove.textContent = 'Удалить счёт';
        remove.onclick = () => { closeModal(); deleteAccount(account.id); };
        modalBody.append(remove);
      }
    });
    if (financeTab === 'operations') {
      redesign.operationLimit = 40;
      rOperationList(a);
      $('#a2Search').oninput = event => { redesign.query = event.target.value; redesign.operationLimit = 40; rOperationList(a); };
      $('#a2OperationFilter').onchange = event => { redesign.operation = event.target.value; redesign.category=''; renderRedesignFinance(); };
    }
    if (financeTab === 'obligations') bindFinanceActions();
  }

  function rGoalKey(title) {
    const key = String(title || '').toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^а-яa-z0-9]/g,'');
    return /подушк/.test(key) ? 'финансоваяподушка' : key;
  }
  const rIsCushionGoal = goal => rGoalKey(goal.title) === 'финансоваяподушка';

  function rGoalProgress(goal) {
    const fromReserve = rIsCushionGoal(goal) && getCushionAccounts().length > 0;
    const current = fromReserve ? getCushionBalance() : goal.id ? goalCurrent(goal) : null;
    const target = Number(goal.target || (fromReserve ? 150000 : 0));
    return { current, target, unit:fromReserve ? '₽' : goal.unit, percent:current === null ? null : rPercent(current,target) };
  }

  function rGoalDone(goal) {
    return Boolean(goal.completedAt || goal.status === 'done' || rGoalProgress(goal).percent >= 100);
  }

  function rAnnualGoals() {
    const source = window.AlexanderSheetsReadModels?.().goals || [];
    const local = new Map(state.goals.map(goal => [rGoalKey(goal.title),goal]));
    const aliases = {
      'финансовыйрост': state.goals.find(goal => goal.autoSource === 'monthlyIncome'),
      'инвестированиеинакоплениекапитала': state.goals.find(goal => goal.autoSource === 'capital' && Number(goal.target) === 1000000)
    };
    const matched = new Set();
    const goals = source.map(row => {
      const key = rGoalKey(row[1]);
      const existing = state.goals.find(goal => goal.source2027Id === String(row[0])) || local.get(key) || aliases[key];
      if (existing) matched.add(existing.id);
      return {...existing, title:row[1], description:row[2], plan:row[3], criteria:row[4], sourceId:String(row[0])};
    });
    return [...goals,...state.goals.filter(goal => !matched.has(goal.id) && (!goal.deadline || goal.deadline.startsWith('2027') || rGoalDone(goal)))];
  }

  function rGoalDescription(goal) {
    const key=rGoalKey(goal.title);
    const source=[goal.description,goal.plan,goal.criteria].filter(Boolean).join(' ');
    // Short, source-backed labels for the approved annual goals.
    if(key==='финансовыйрост' && /250\s*000/u.test(source)) return '250 000 ₽ чистыми в месяц';
    if(key==='развитиеsenyamarketing' && /клиент/u.test(source) && /прибыл/u.test(source)) return 'Стабильный поток клиентов и прибыль';
    if(key==='финансоваяподушка') return 'Финансовый резерв';
    if(key==='здоровьеифизическаяформа' && /2-3 раза в неделю/u.test(source)) return 'Тренировки 2-3 раза в неделю';
    if(key==='активныепутешествия' && /бюджет/u.test(source)) return 'Поездки в рамках бюджета';
    if(key==='созданиеиразвитиесобственныхпродуктов' && /RIFT/u.test(source) && /новый продукт|новые продукты/u.test(source)) return 'Развитие RIFT и новый продукт';
    if(key==='инвестированиеинакоплениекапитала' && /инвест/u.test(source)) return 'Регулярные инвестиции';
    if(key==='профессиональноеразвитиемаркетингиии' && /2 профильных курса/u.test(source) && /3 практических решения/u.test(source)) return '2 курса и 3 практических решения';
    if(key==='личнаяжизньикачествожизни' && /семье/u.test(source)) return 'Семья, друзья и отдых';
    return rCompactText(goal.criteria || goal.description || goal.nextAction || '',55);
  }

  function rGoalRows(goals) {
    return goals.map((goal,i) => {
      const {current,percent,target,unit} = rGoalProgress(goal);
      const direction = goal.direction || goal.category || (goal.unit === '₽' || rIsCushionGoal(goal) || goal.autoSource === 'capital' || goal.autoSource === 'monthlyIncome' ? 'Финансы' : '');
      const meta=[direction,rGoalDone(goal) ? 'Завершено' : goal.status ? lifeStatusText(goal.status) : '',goal.deadline ? dateText(goal.deadline) : ''].filter(Boolean).join(' · ');
      const brief=rGoalDescription(goal);
      const measured = percent !== null ? rAmount(current,unit) + ' из ' + rAmount(target,unit) : '';
      const description=percent===null ? brief || meta : meta;
      return rRow(rIcon(rIsCushionGoal(goal) ? 'layers' : direction === 'Финансы' ? 'trend' : 'target'), `<strong>${esc(goal.title)}</strong>${description ? `<small class="a2-card-description">${rPreview(description)}</small>` : ''}${rProgress(percent)}${measured ? `<small class="a2-card-metric">${measured}</small>` : ''}`,`<b class="a2-green">${percent === null ? '' : percent + '%'}</b>${uiIcon('arrow')}`,`data-a2-goal="${i}"`);

    }).join('');
  }

  function rOpenGoal(goal) {
    const item = state.goals.find(entry => entry.id === goal.id);
    if (!goal.sourceId && item) {
      openGoalModal(item);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn secondary';
      remove.textContent = 'Удалить цель';
      remove.onclick = () => { closeModal(); removeItem('goals',item.id); };
      modalBody.append(remove);
      return;
    }
    openModal(goal.title,`<p>${esc(goal.description || '')}</p>${goal.plan ? `<h3>План достижения</h3><p>${esc(goal.plan)}</p>` : ''}${goal.criteria ? `<h3>Ориентиры и критерии</h3><p>${esc(goal.criteria)}</p>` : ''}${rButton('a2EditLinkedGoal','Изменить прогресс','target')}`,null,{hideActions:true});
    $('#a2EditLinkedGoal')?.addEventListener('click', () => { closeModal(); openGoalModal(item || null,goal); });
  }

  const rLifeKind = item => {
    const type = item.type === 'done' ? item.originalType : item.type;
    return ({wish:'wish',travel:'wish',dream:'dream',goal:'dream'})[type] || 'done';
  };
  function rLifeThumb(item, icon) {
    const name = String(item.title || '').toLowerCase();
    const matching = [
      [/apple watch/,'watch'],[/macbook/,'macbook'],[/playstation|ps5/,'playstation'],
      [/mercedes|мерседес/,'mercedes'],[/porsche|порше/,'porsche'],[/путешествие по европе/,'europe']
    ].find(([pattern]) => pattern.test(name));
    return matching ? `<img class="a2-thumb" src="assets/redesign/${matching[1]}.webp" alt="" loading="lazy">` : rIcon(icon);
  }

  function rLifeRows(items, fund, archive = false) {
    const allocations = items.filter(item => Number(item.savedAmount) > 0);
    const valid = Number.isFinite(fund) && sum(allocations.map(item => Number(item.savedAmount))) <= fund;
    return items.map(item => {
      const amount = valid && item.savedAmount !== undefined && item.savedAmount !== '' && Number(item.savedAmount) >= 0 ? Number(item.savedAmount) : null;
      const percent = amount === null ? null : rPercent(amount,Number(item.budget));
      const detail = archive ? (item.completedAt ? dateText(item.completedAt.slice(0,10)) : 'Дата завершения не указана')
        : [item.budget > 0 ? 'Стоимость: ' + money(item.budget) : 'Стоимость не указана',rLifeKind(item) === 'dream' && item.priority ? 'Приоритет: ' + ({high:'Высокий',medium:'Средний',low:'Низкий'}[item.priority] || item.priority) : ''].filter(Boolean).join(' · ');
      return rRow(rLifeThumb(item,rLifeKind(item) === 'wish' ? 'gift' : 'target'),`<strong>${esc(item.title)}</strong><small>${esc(detail)}</small>${rProgress(percent)}${percent === null || archive ? '' : `<small>Накоплено: ${money(amount)} · Осталось: ${money(Math.max(0,item.budget-amount))}</small>`}`,`<b class="a2-green">${archive ? '✓' : percent === null ? '' : percent + '%'}</b>${uiIcon('arrow')}`,`data-a2-life="${esc(item.id)}"`);
    }).join('');
  }

  function rCoverFund(wish) {
    return state.accounts.find(account => account.name.trim().toLowerCase() === (wish ? 'желания' : 'фонд мечт'));
  }

  function rWishBudget(items, fund) {
    const priced = items.filter(item => Number.isFinite(Number(item.budget)) && Number(item.budget) > 0);
    const total = sum(priced.map(item => Math.round(Number(item.budget) * 100))) / 100;
    const missing = items.length - priced.length;
    const balance = Number(fund?.balance);
    return `<div class="a2-wish-budget">
      <small>${missing ? 'Всего по желаниям с ценой' : 'Всего нужно на желания'} <strong>${money(total)}</strong></small>
      ${priced.length && Number.isFinite(balance) ? `<small>Осталось накопить <strong>${money(Math.max(0,total-Math.max(0,balance)))}</strong></small>` : ''}
      ${missing ? `<small>Без цены: ${missing}</small>` : ''}
    </div>`;
  }

  function renderRedesignGoals() {
    if (goalView === 'progress') goalView = 'goals';
    let goals = rAnnualGoals();
    const navigation = rSegments('a2-goals',[['goals','Все цели'],['wish','Желания'],['dream','Мечты'],['archive','Архив']],goalView);
    let body;
    if (goalView === 'goals') {
      goals = goals.filter(goal => goal.sourceId || !goal.deadline || goal.deadline.startsWith('2027'));
      const done = goals.filter(rGoalDone).length;
      const active = goals.length-done;
      const model = window.AlexanderSheetsReadModels?.();
      const stats = [['Всего целей',goals.length,'target'],['В работе',active,'chart'],['Завершено',done,'check']];
      const filters = rSegments('a2-goal-filter',[['all','Все'],['finance','Финансовые'],['personal','Личные'],['done','Завершённые']],redesign.goalFilter,'a2-subsegments');
      const financial = goal => goal.unit === '₽' || rIsCushionGoal(goal) || goal.autoSource === 'capital' || goal.autoSource === 'monthlyIncome' || /финансов|капитал|инвестици/i.test(goal.title);
      goals = goals.filter(goal => ({all:true,finance:financial(goal),personal:!financial(goal),done:rGoalDone(goal)})[redesign.goalFilter]);
      body = filters + `<div class="a2-stats">${stats.map(([label,value,icon]) => rCard(rValue(label,value,icon))).join('')}</div>` +
        (!model?.goals ? rEmpty('Подключи Google для загрузки целей') : model.goalsError ? rEmpty('Сохранённый список целей') : '') +
        (rGoalRows(goals) || rEmpty('Целей в этом разделе нет')) + rButton('a2AddGoal','Добавить цель');
    } else if (goalView === 'archive') {
      const completed = [...state.lifeMap.filter(item => item.status === 'done' || item.type === 'done').map(item => ({...item,kind:rLifeKind(item)})),
        ...goals.filter(rGoalDone).map(goal => ({...goal,kind:'goal'}))];
      const visible = completed.filter(item => redesign.archive === 'all' || item.kind === redesign.archive);
      const groups = new Map();
      for (const item of visible) {
        const year = /^\d{4}-/.test(item.completedAt || '') ? item.completedAt.slice(0,4) : 'Без даты';
        if (!groups.has(year)) groups.set(year,[]);
        groups.get(year).push(item);
      }
      body = rCard(rValue('Завершено',completed.length,'check')) +
        rSegments('a2-archive',[['all','Все'],['goal','Цели'],['wish','Желания'],['dream','Мечты']],redesign.archive,'a2-subsegments') +
        ([...groups.keys()].sort((a,b) => (Number(b)||0) - (Number(a)||0)).map(year => rHeading(year,rBadge(groups.get(year).length + ' завершено')) +
          groups.get(year).map(item => item.kind === 'goal' ? rGoalRows([item]).replace('data-a2-goal="0"',`data-a2-goal="${goals.findIndex(g => g.id === item.id && g.sourceId === item.sourceId)}"`) : rLifeRows([item],NaN,true)).join('')).join('') || rEmpty('Завершённых записей пока нет'));
    } else {
      const wish = goalView === 'wish';
      const fund = rCoverFund(wish);
      const items = state.lifeMap.filter(item => item.status !== 'done' && item.type !== 'done' && rLifeKind(item) === goalView);
      body = (wish || fund ? rCard(rValue(wish ? 'Фонд желаний' : 'Фонд мечт',fund ? money(fund.balance) : 'Счёт не найден',wish ? 'layers' : 'target') + (wish ? (fund ? '<small>Доступно для покупок</small>' : '') + rWishBudget(items,fund) : ''),wish ? 'a2-fund a2-wish-fund' : 'a2-fund') : '') +
        rHeading(wish ? 'Мои желания' : 'Мои мечты',rBadge(String(items.length))) +
        (rLifeRows(items,fund?.balance) || rEmpty(wish ? 'Желаний пока нет' : 'Мечтаний пока нет')) + rButton('a2AddLife',wish ? 'Добавить желание' : 'Добавить мечту');
    }
    const annualSubtitle = 'Личные и финансовые цели';
    const subtitle = goalView === 'goals' ? annualSubtitle : 'Цели, желания и мечты';
    app.innerHTML = `<div class="a2-heading a2-goals-heading"><h1>${goalView === 'goals' ? 'Цели 2027' : 'Цели'}</h1><p>${subtitle}</p><p class="a2-goals-heading-size" aria-hidden="true">${annualSubtitle}</p></div>` + navigation + body;
    $$('[data-a2-goals]').forEach(button => button.onclick = () => {
      if (goalView === button.dataset.a2Goals) return;
      goalView = button.dataset.a2Goals;
      renderRedesignGoals();
    });
    $$('[data-a2-goal-filter]').forEach(button => button.onclick = () => { redesign.goalFilter = button.dataset.a2GoalFilter; renderRedesignGoals(); });
    $$('[data-a2-archive]').forEach(button => button.onclick = () => { redesign.archive = button.dataset.a2Archive; renderRedesignGoals(); });
    $$('[data-a2-goal]').forEach(button => button.onclick = () => { const goal = goals[Number(button.dataset.a2Goal)]; if (goal) rOpenGoal(goal); });
    $$('[data-a2-life]').forEach(button => button.onclick = () => {
      const item = state.lifeMap.find(entry => entry.id === button.dataset.a2Life);
      if (!item) return;
      openLifeModal(item);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn secondary';
      remove.textContent = 'Удалить запись';
      remove.onclick = () => { closeModal(); removeItem('lifeMap',item.id); };
      modalBody.append(remove);
    });
    $('#a2AddGoal')?.addEventListener('click', () => openGoalModal());
    $('#a2AddLife')?.addEventListener('click', () => openLifeModal(null,goalView));
  }

  const rAiDate = date => new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeZone:'Europe/Moscow'}).format(new Date(date));

  function renderRedesignAssistant() {
    const data = window.AlexanderSheetsReadModels?.();
    const rows = data?.ai || [];
    const recent = rows[0];
    const recommendations = rows.filter(row => row.recommendation);
    const next = recommendations.find(row => /^(высокий|критический|p0|p1)$/i.test(row.priority) && !/закрыто|выполнено/i.test(row.status));
    const forecasts = rows.filter(row => /прогноз/i.test(row.direction) && new RegExp('^' + redesign.forecast + '\\s*мес').test(row.period));
    app.innerHTML = rHead('AI-ассистент','Анализ и рекомендации') +
      rCard(`${rIcon('spark') }<div>${rBadge('Инсайт дня')}${recent ? `<button type="button" class="a2-insight-link" data-a2-ai="${esc(recent.id)}"><strong>${rPreview(recent.conclusion || recent.fact,75)}</strong>${uiIcon('arrow')}</button><small>${esc(rAiDate(recent.checkedAt))}</small>${data?.aiError ? '<small> · Сохранённый результат</small>' : ''}` : rEmpty('Подтверждённых результатов пока нет')}</div>`,'a2-insight') +
      rCard(rHeading('Рекомендации') + (recommendations.length ? recommendations.map(row => rRow(rIcon('trend'),`<strong class="a2-ai-excerpt">${rPreview(row.recommendation,65)}</strong><small>${esc(row.specialist)} · ${esc(rAiDate(row.checkedAt))}</small>`,uiIcon('arrow'),`data-a2-ai="${esc(row.id)}"`)).join('') : rEmpty('Рекомендаций пока нет'))) +
      rCard(rHeading('Прогноз',rSegments('a2-forecast',[['1','1 мес.'],['3','3 мес.'],['12','12 мес.']],redesign.forecast,'a2-subsegments')) + '<small>Капитал</small>' + (forecasts.length ? `<button type="button" class="a2-compact-detail" data-a2-ai="${esc(forecasts[0].id)}" data-ai-detail="forecast">${rPreview(forecasts[0].conclusion || forecasts[0].fact,75)}${uiIcon('arrow')}</button><small>${esc(rAiDate(forecasts[0].checkedAt))}</small>` : rEmpty('Нет прогноза'))) +
      rCard(`<h2>${uiIcon('target')} Следующий шаг</h2>${next ? `<button type="button" class="a2-compact-detail" data-a2-ai="${esc(next.id)}">${rPreview(next.recommendation,65)}${uiIcon('arrow')}</button>` : rEmpty('Нет приоритетного шага')}`);
    $$('[data-a2-forecast]').forEach(button => button.onclick = () => { redesign.forecast = button.dataset.a2Forecast; renderRedesignAssistant(); });
    $$('[data-a2-ai]').forEach(button => button.onclick = () => {
      const row = rows.find(item => item.id === button.dataset.a2Ai);
      if (row) {
        const insight = button.classList.contains('a2-insight-link');
        const forecast = button.dataset.aiDetail === 'forecast';
        const details = insight || forecast ? row.conclusion : row.recommendation;
        openModal(forecast ? 'Прогноз' : insight ? 'Инсайт дня' : 'Рекомендация',`<div class="a2-ai-details">${details && details !== row.fact ? `<p>${esc(details)}</p>` : ''}<p>${esc(row.fact)}</p><small>${esc(row.specialist)} · ${esc(rAiDate(row.checkedAt))}</small></div>`,null,{hideActions:true});
      }
    });
  }

  window.addEventListener('aos:sheets-read-models', () => {
    if (currentScreen === 'growth' || currentScreen === 'assistant') render();
  });

  function hideStartupSplash() {
    const splash = document.getElementById('appSplash');
    if (!splash) return;
    splash.classList.add('splash-hidden');
    window.setTimeout(() => splash.remove(), 250);
  }

  saveState({ history: false, snapshot: false });
  ensureRecurringObligations();
  render();
  const reviewWeek = localISO(startOfWeek(new Date()));
  const hasCurrentReview = state.weeklyReviews.some(review => review.weekStart === reviewWeek);
  if (security.pinEnabled || security.faceIdEnabled) lockApp();
  requestAnimationFrame(hideStartupSplash);
})();






/* V12.6 lightweight native shell safeguards */
(function nativeShellSafeguards(){
  let horizontalFrame = 0;
  const correctHorizontalOffset = () => {
    if (horizontalFrame) return;
    horizontalFrame = requestAnimationFrame(() => {
      horizontalFrame = 0;
      if (Math.abs(window.scrollX || 0) > 1) window.scrollTo(0, window.scrollY || 0);
    });
  };
  window.addEventListener('scroll', correctHorizontalOffset, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(correctHorizontalOffset, 120), { passive: true });
  document.addEventListener('gesturestart', event => event.preventDefault(), { passive: false });
  document.addEventListener('gesturechange', event => event.preventDefault(), { passive: false });
  document.addEventListener('gestureend', event => event.preventDefault(), { passive: false });
})();
