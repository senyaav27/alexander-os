/* Alexander OS | Sheets Sync Rescue 15.8.5 (2026-10-24)
 * Drop-in replacement for repository-root brand-sheets.js.
 * OAuth runs in the browser. Plan fields are sent only when enabled for the configured sheet.
 * This module never deletes local transactions, accounts, notes or passwords.
 */
(() => {
  'use strict';
  const STATE_KEY = 'alexander_os_v1';
  const SETTINGS_KEY = 'aos_gsheets_sync_v1';
  const CHECKPOINT_KEY = 'aos_sheets_review_checkpoint_v1';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const SESSION_KEY = 'aos_google_tab_session_v1';
  const FINANCE_TABS = [
    { title: 'AOS_Операции', headers: ['ID','Дата','Тип','Название','Сумма ₽','Категория','Счёт','Обязательность','Контекст','Создано'] },
    { title: 'AOS_Переводы', headers: ['ID','Дата','Откуда','Куда','Сумма ₽','Создано'] },
    { title: 'AOS_Обязательства', headers: ['ID','Тип','Название','Сумма ₽','Срок','Статус'] },
    { title: 'AOS_Счета', headers: ['ID','Название счёта','Тип','Назначение','Текущий баланс ₽','Базовый баланс ₽','Основной','Обновлено'] },
    { title: 'AOS_Лимиты', headers: ['ID','Месяц','Лимит расходов ₽'] }
  ];
  const PLAN_TABS = [
    { title: 'AOS_Задачи', headers: ['ID','Название','ID проекта','Приоритет','Срок','Статус'] },
    { title: 'AOS_Проекты', headers: ['ID','Название','Статус','Ожидаемая сумма ₽','Следующее действие'] },
    { title: 'AOS_Цели', headers: ['ID','Название','Текущий прогресс','Цель','Срок','Единица','Следующее действие'] },
    { title: 'AOS_Желания_и_мечты', headers: ['ID','Название','Тип','Подкатегория','Приоритет','Статус','Бюджет ₽','Срок','Следующее действие'] }
  ];
  const activeTabs = () => cfg.includePlan ? [...FINANCE_TABS, ...PLAN_TABS] : FINANCE_TABS;
  const $ = id => document.getElementById(id);
  const safe = v => String(v == null ? '' : v);
  const read = key => { try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; } };
  const makeFinance = s => ({
    accounts: Array.isArray(s?.accounts) ? s.accounts : [],
    transactions: Array.isArray(s?.transactions) ? s.transactions : [],
    accountTransfers: Array.isArray(s?.accountTransfers) ? s.accountTransfers : [],
    obligations: Array.isArray(s?.obligations) ? s.obligations : []
  });
  const DEFAULT_CONNECTION = Object.freeze({
    clientId: '596257948248-e9odkbdc8v6kbjmgnob671ci3nr3hj2p.apps.googleusercontent.com',
    spreadsheetId: '10s5KwOTc6tY5NwgD737IpDPo0yKfEM_tkqXQaGJJFeU',
    goalsSpreadsheetId: '11G95k5trPLeVuTjhoWDCmPE5V1bdDsZ-IDe30kbb374',
    includePlan: true
  });
  const FINANCE_SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + DEFAULT_CONNECTION.spreadsheetId + '/edit?usp=drivesdk';
  function connectionDefaults(saved) {
    return {
      ...DEFAULT_CONNECTION,
      includePlan: typeof saved.includePlan === 'boolean' ? saved.includePlan : DEFAULT_CONNECTION.includePlan
    };
  }
  const savedConnection = read(SETTINGS_KEY);
  let cfg = connectionDefaults(savedConnection);
  // The canonical body source is recovered and persisted below after validation.
  const restoredCheckpoint = read(CHECKPOINT_KEY);
  let accessToken = '', expiresAt = 0, tokenClient = null, busy = false;
  let liveEnabled = false, lastSynced = '', lastVerifiedAt = restoredCheckpoint.sheetId === cfg.spreadsheetId ? restoredCheckpoint.verifiedAt || '' : '', debounceTimer = 0, dialog, statusNode;
  let inMemoryFinance = null, localPersisted = true, dataStorageWarning = '';
  let needsLogin = false, lastRetainedRows = 0;
  const retainedSummary = count => count ? ' Импортировано операций: ' + count + '.' : '';
  let syncAgain = false, authorizing = false, lastFailedFingerprint = '';
  function clearTabSession(){try{sessionStorage.removeItem(SESSION_KEY);}catch(_){} }
  function rememberTabSession(){try{sessionStorage.setItem(SESSION_KEY,JSON.stringify({token:accessToken,expiresAt,clientId:cfg.clientId}));}catch(_){} }
  function restoreTabSession(){
    try{const saved=JSON.parse(sessionStorage.getItem(SESSION_KEY)||'null');
      if(saved?.clientId===cfg.clientId&&typeof saved.token==='string'&&saved.token&&Number.isFinite(saved.expiresAt)&&saved.expiresAt>Date.now()&&saved.expiresAt<=Date.now()+3600000){accessToken=saved.token;expiresAt=saved.expiresAt;liveEnabled=true;return true;}
    }catch(_){}clearTabSession();return false;
  }
  // When app.js saves financial data, verify durable storage. On QuotaExceeded,
  // retry without old undo snapshots (history ONLY). Never delete live records.
  // The original app.js silently catches storage errors and keeps a temporary copy.
  // Capture the latest finance fields before that catch so Sheets can sync accurately.
  (function safeguardStorage() {
    const nativeSet = Storage.prototype.setItem;
    if (nativeSet.__aosSyncRescue) return;
    const wrapped = function(key, value) {
      if (key !== STATE_KEY) return nativeSet.call(this, key, value);
      let incoming;
      try { incoming = JSON.parse(String(value)); } catch (_) { return nativeSet.call(this, key, value); }
      try {
        nativeSet.call(this, key, value);
        localPersisted = true;
        dataStorageWarning = '';
      } catch (originalError) {
        let saved = false;
        const history = Array.isArray(incoming.history) ? incoming.history : [];
        // Undo history is expendable; transactions, accounts and obligations are not.
        const keepOptions = [...new Set([6, 3, 1, 0].filter(n => history.length > n))];
        for (const keep of keepOptions) {
          try {
            const compact = { ...incoming, history: history.slice(0, keep) };
            nativeSet.call(this, key, JSON.stringify(compact));
            saved = true;
            dataStorageWarning = 'Память была переполнена: сокращена история отмены. Финансовые записи сохранены.';
            break;
          } catch (_) { /* Try a smaller undo history only. */ }
        }
        localPersisted = saved;
        if (!saved) {
          dataStorageWarning = 'ВНИМАНИЕ: iPhone не сохранил изменения! Создай полную резервную копию JSON до закрытия приложения.';
          console.error('[Alexander OS] Cannot persist finance state:', originalError);
        }
      }
      if (localPersisted) inMemoryFinance = makeFinance(incoming);
      window.__AOS_SHEETS_MEMORY_FINANCE = inMemoryFinance;
      window.__AOS_SHEETS_LOCAL_PERSISTED = localPersisted;
      window.dispatchEvent(new Event('aos-finance-changed'));
      // Preserve app.js behavior: it treats a successful return as saved,
      // and previously caught failures silently. We explicitly warn now.
      if (!localPersisted) {
        if (!window.__AOS_SHEETS_WARNED) {
          window.__AOS_SHEETS_WARNED = true;
          setTimeout(() => alert(dataStorageWarning), 150);
        }
        throw new DOMException('Alexander OS: local data not persisted', 'QuotaExceededError');
      }
    };
    wrapped.__aosSyncRescue = true;
    Storage.prototype.setItem = wrapped;
  })();

  function financePayload() {
    const source = inMemoryFinance || read(STATE_KEY);
    const accountNames = new Map((source.accounts || []).map(a => [safe(a.id), safe(a.name)]));
    const transactions = (source.transactions || [])
      .filter(t => t && (t.type === 'income' || t.type === 'expense') && Number.isFinite(Number(t.amount)))
      .map(t => [safe(t.id),safe(t.date),t.type === 'income'?'Доход':'Расход',safe(t.title),Number(t.amount),safe(t.category),accountNames.get(safe(t.accountId))||'',safe(t.necessity),safe(t.scope),safe(t.createdAt)]);
    const transfers = (source.accountTransfers || [])
      .filter(t => t && Number.isFinite(Number(t.amount)))
      .map(t => [safe(t.id),safe(t.date),accountNames.get(safe(t.fromAccountId))||safe(t.fromName),accountNames.get(safe(t.toAccountId))||safe(t.toName),Number(t.amount),safe(t.createdAt)]);
    const obligations = (source.obligations || [])
      .filter(t => t && Number.isFinite(Number(t.amount)))
      .map(t => [safe(t.id),safe(t.type),safe(t.title),Number(t.amount),safe(t.dueDate||t.due),safe(t.status)]);
    const accounts = (source.accounts || [])
      .filter(a => a && a.id && typeof a.name === 'string')
      .map(a => {
        const balance = Number(a.balance);
        const base = Number(a.baseBalance);
        return [safe(a.id), safe(a.name), safe(a.type), safe(a.purpose),
          Number.isFinite(balance) ? Math.round(balance * 100) / 100 : 0,
          Number.isFinite(base) ? Math.round(base * 100) / 100 : 0,
          a.isDefault ? 'Да' : 'Нет', ''];
      });
    // The timestamp column is intentionally blank here: it is populated at
    // write time, not in the fingerprint, so idle syncs cannot churn forever.
    const profile = read(STATE_KEY).profile || {};
    const limits = [['default', 'По умолчанию', Number(profile.monthlyExpenseLimit) || 0],
      ...Object.entries(profile.monthlyExpenseLimits || {}).filter(([key, value]) => /^\d{4}-\d{2}$/.test(key) && Number.isFinite(value))
        .sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, key, value])];
    return [transactions, transfers, obligations, accounts, limits];
  }
  function sheetPayload() {
    const finance = financePayload();
    if (!cfg.includePlan) return finance;
    const source = read(STATE_KEY);
    const capital = (source.accounts || []).reduce((sum, account) => sum + Number(account.balance || 0), 0)
      - (source.obligations || []).filter(item => item.type === 'debt' && item.status === 'open').reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const date = new Date();
    const month = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
    const today = month + '-' + String(date.getDate()).padStart(2, '0');
    const income = (source.transactions || []).filter(item => item.type === 'income' && safe(item.date).startsWith(month) && safe(item.date) <= today)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const goals = (source.goals || []).map(goal => {
      const current = goal.autoSource === 'capital' ? capital : goal.autoSource === 'monthlyIncome' ? income : Number(goal.current || 0);
      return [safe(goal.id), safe(goal.title), ['capital', 'monthlyIncome'].includes(goal.autoSource) || goal.unit === '₽' ? Math.round(current * 100) / 100 : current, Number(goal.target || 0), safe(goal.deadline), safe(goal.unit), safe(goal.nextAction)];
    });
    return [...finance,
      (source.tasks || []).map(task => [safe(task.id), safe(task.title), safe(task.projectId), safe(task.priority), safe(task.due), safe(task.status)]),
      (source.projects || []).map(project => [safe(project.id), safe(project.name), safe(project.status), Number(project.value || 0), safe(project.next)]),
      goals,
      (source.lifeMap || []).map(item => [safe(item.id), safe(item.title), safe(item.type), safe(item.category),
        safe(item.priority), safe(item.status), Number(item.budget || 0), safe(item.deadline), safe(item.nextStep)])
    ];
  }

  const GOAL_HEADERS = ['№','Цель','Формулировка','План достижения','Ориентиры и критерии'];
  const AI_HEADERS = ['ID','Дата и время проверки','AI-специалист','Направление','Источник данных','Период анализа','Подтверждённый факт','Вывод','Риск или возможность','Рекомендация','Приоритет','Статус','Следующая проверка','Подтверждение исполнения'];
  const READ_MODELS_KEY = 'aos_sheets_read_models_v1';
  let readModels = read(READ_MODELS_KEY);
  let readModelsRequest = null;
  function isPersonalSheetResult(row) {
    const direction = safe(row.direction).trim();
    const source = safe(row.source);
    const topic = /(?:финанс|цел[ьи]|капитал|накоплен|бюджет|расход|доход|задолжен|кредит|резерв|подушк)/iu;
    const allowedSource = /(?:^|[^\p{L}\p{N}_])(?:AOS_(?:Счета|Операции|Переводы|Обязательства|Лимиты|Сводка|Цели|Желания_и_мечты)|Цели\s+2027)(?![\p{L}\p{N}_])/iu;
    const workMetrics = /(?:\b(?:CPI|CPA|CPC|CPM|CTR|ROAS|AppMetrica)\b|конверси|реклам|маркетинг|кампани|ТВО[ЕЁ])/iu;
    return topic.test(direction) && allowedSource.test(source) &&
      !workMetrics.test([direction,source,row.fact,row.conclusion,row.signal,row.recommendation].join(' '));
  }

  window.AlexanderSheetsReadModels = () => {
    if (readModels.sheetId !== cfg.spreadsheetId) return {};
    return {...readModels,goals:readModels.goalsSheetId === cfg.goalsSpreadsheetId ? readModels.goals : undefined,ai:Array.isArray(readModels.ai) ? readModels.ai.filter(isPersonalSheetResult) : undefined};
  };

  function checkedReadRows(result, headers) {
    const [header,...rows] = result.valueRanges?.[0]?.values || [];
    if (!header || !headers.every((value,i) => header[i] === value)) throw new Error('Заголовки источника отличаются.');
    return rows;
  }

  function checkedAiResults(rows) {
    const counts = new Map();
    for (const [id] of rows) counts.set(safe(id).trim(),(counts.get(safe(id).trim()) || 0)+1);
    return rows.flatMap(([id,when,specialist,direction,source,period,fact,conclusion,signal,recommendation,priority,status,nextCheck,evidence]) => {
      const key = safe(id).trim();
      const date = Date.parse(when);
      if (!key || counts.get(key) !== 1 || !safe(fact).trim() || !safe(specialist).trim() || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(when) || !Number.isFinite(date) || date > Date.now() + 300000) return [];
      return [{id:key, checkedAt:new Date(date).toISOString(),specialist,direction,source,period,fact,conclusion,signal,recommendation,priority,status,nextCheck,evidence}];
    }).filter(isPersonalSheetResult).sort((a,b) => b.checkedAt.localeCompare(a.checkedAt)).slice(0,10);
  }

  function refreshReadModels() {
    const sheetId = cfg.spreadsheetId;
    const token = accessToken;
    const goalsSheetId = cfg.goalsSpreadsheetId;
    if (!liveEnabled || !navigator.onLine || (readModelsRequest?.token === token && readModelsRequest?.sheetId === sheetId && readModelsRequest?.goalsSheetId === goalsSheetId)) return;
    const request = { token, sheetId, goalsSheetId };
    readModelsRequest = request;
    const valuePath = (tab,columns) => '/values:batchGet?' + new URLSearchParams({ranges:quote(tab) + '!' + columns,valueRenderOption:'FORMATTED_VALUE'});
    Promise.allSettled([
      goalsSheetId ? googleApi(valuePath('Цели 2027','A1:E'),{},goalsSheetId).then(result => checkedReadRows(result,GOAL_HEADERS).filter(row => safe(row[0]).trim() && safe(row[1]).trim())) : Promise.resolve(undefined),
      googleApi(valuePath('AOS_AI_Результаты','A1:N')).then(result => checkedAiResults(checkedReadRows(result,AI_HEADERS)))
    ]).then(([goals,ai]) => {
      if (cfg.spreadsheetId !== sheetId || accessToken !== token || cfg.goalsSpreadsheetId !== goalsSheetId || !liveEnabled) return;
      const previous = window.AlexanderSheetsReadModels();
      readModels = {
        sheetId,
        goalsSheetId,
        goals: goals.status === 'fulfilled' ? goals.value : previous.goalsSheetId === goalsSheetId ? previous.goals : undefined,
        ai: ai.status === 'fulfilled' ? ai.value : previous.ai,
        goalsError: goals.status !== 'fulfilled',
        aiError: ai.status !== 'fulfilled'
      };
      renderReadModelStatus();
      if (JSON.stringify(previous) === JSON.stringify(readModels)) return;
      try { localStorage.setItem(READ_MODELS_KEY,JSON.stringify(readModels)); } catch (_) {}
      window.dispatchEvent(new Event('aos:sheets-read-models'));
    }).finally(() => { if (readModelsRequest === request) readModelsRequest = null; });
  }

  window.AlexanderSheetsStatus = () => {
    const connected = Boolean(liveEnabled && accessToken && cfg.spreadsheetId && Date.now() < expiresAt);
    const local = JSON.stringify(sheetPayload());
    const checkpoint = read(CHECKPOINT_KEY);
    const pending = Boolean(pendingNotice || (checkpoint.sheetId === cfg.spreadsheetId && checkpoint.localFingerprint && checkpoint.localFingerprint !== local));
    return { connected, busy:busy || authorizing, pending, offline:!navigator.onLine, error: statusNode?.dataset.kind === 'error', verifiedAt: lastVerifiedAt, current: localPersisted && connected && !!lastSynced && lastSynced === local };
  };


  // In-app iOS-style notices. These observe the verified sync lifecycle only.
  let observedPayload = null, pendingNotice = null, noticeNode = null, noticeTimer = 0, lastLocalNotice = 0;
  function showSyncNotice(title, message, kind) {
    if (document.hidden || document.getElementById('lockScreen')?.hidden === false) return;
    if (!noticeNode) {
      noticeNode = document.createElement('button');
      noticeNode.type = 'button';
      noticeNode.className = 'aos-ios-sync-push';
      noticeNode.setAttribute('aria-live', 'polite');
      noticeNode.innerHTML = '<span class="aos-sync-push-icon"><img src="assets/home/imgIconSheets.svg" alt="" width="24" height="24"></span><span class="aos-sync-push-copy"><span class="aos-sync-push-heading"><span>GOOGLE ТАБЛИЦЫ</span><span>сейчас</span></span><strong></strong><span class="aos-sync-push-message"></span></span>';
      noticeNode.addEventListener('click', () => { clearTimeout(noticeTimer); noticeNode?.remove(); noticeNode = null; });
      document.body.appendChild(noticeNode);
    }
    noticeNode.dataset.kind = kind;
    noticeNode.querySelector('strong').textContent = title;
    noticeNode.querySelector('.aos-sync-push-message').textContent = message;
    noticeNode.setAttribute('aria-label', title + '. ' + message + '. Нажми, чтобы скрыть.');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { noticeNode?.remove(); noticeNode = null; }, kind === 'error' ? 5200 : kind === 'pending' ? 3500 : 2600);
  }
  function observeLocalSave() {
    if (!localPersisted) return;
    const fingerprint = JSON.stringify(sheetPayload());
    if (observedPayload === null) { observedPayload = fingerprint; return; }
    if (fingerprint === observedPayload) return;
    observedPayload = fingerprint;
    if (!cfg.spreadsheetId || !cfg.clientId) return;
    pendingNotice = { fingerprint, state: 'pending', sheetId: cfg.spreadsheetId };
    lastLocalNotice = Date.now();
    const connected = window.AlexanderSheetsStatus().connected;
    showSyncNotice('Сохранено на устройстве', connected ? 'Ожидает проверки записи' : 'Для синхронизации нужен вход в Google', 'pending');
  }
  window.AlexanderSheetsConsumeNotice = () => {
    const handled = lastLocalNotice > 0 && Date.now() - lastLocalNotice < 1000;
    lastLocalNotice = 0;
    return handled;
  };
  function finishSyncNotice(fingerprint, kind, message) {
    if (!pendingNotice || pendingNotice.sheetId !== cfg.spreadsheetId || pendingNotice.fingerprint !== fingerprint) return;
    if (pendingNotice.state === kind) return;
    pendingNotice.state = kind;
    if (kind === 'success') {
      pendingNotice = null;
      showSyncNotice('Синхронизация завершена', 'Запись в таблице подтверждена', 'success');
    } else {
      showSyncNotice('Синхронизация не подтверждена', message || 'Открой Google Таблицы в приложении', 'error');
    }
  }
  function onLocalFinanceChanged() {
    observeLocalSave();
    queueSync();
    if (statusNode) status(statusNode.textContent,statusNode.dataset.kind);
  }

  function status(message, kind = '') {
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.kind = kind;
    updateDialogActions();
    const current = window.AlexanderSheetsStatus();
    $('aosSyncPending').textContent = current.pending ? 'Есть изменения, ожидающие подтверждения' : '';
    renderReadModelStatus();
    $('aosSyncLast').textContent = current.verifiedAt
      ? 'Последняя успешная синхронизация: ' + new Date(current.verifiedAt).toLocaleString('ru-RU')
      : 'Успешных синхронизаций пока нет';
    window.dispatchEvent(new Event('aos:sheets-status'));
  }
  function renderReadModelStatus() {
    const node=$('aosReadModelStatus');
    if(!node)return;
    const model=window.AlexanderSheetsReadModels();
    if(!liveEnabled || !accessToken || Date.now()>=expiresAt){node.textContent='';return;}
    const goals = !cfg.goalsSpreadsheetId ? 'не подключены' : model.goalsSheetId !== cfg.goalsSpreadsheetId ? 'проверяются' : model.goalsError ? 'ошибка чтения' : Array.isArray(model.goals) ? 'прочитаны ('+model.goals.length+')' : 'проверяются';
    const ai = model.aiError ? 'ошибка чтения' : Array.isArray(model.ai) ? 'прочитаны ('+model.ai.length+')' : 'проверяются';
    node.textContent='Цели 2027: '+goals+' · AI-результаты: '+ai;
  }
  function connectionInputs() {
    const { clientId, spreadsheetId, goalsSpreadsheetId } = DEFAULT_CONNECTION;
    return { clientId, spreadsheetId, goalsSpreadsheetId };
  }
  function updateDialogActions() {
    const { clientId, spreadsheetId } = connectionInputs();
    const sameTarget = clientId === cfg.clientId && spreadsheetId === cfg.spreadsheetId;
    const connected = sameTarget && liveEnabled && accessToken && Date.now() < expiresAt;
    $('aosSyncLogin').hidden = Boolean(connected);
    $('aosSyncLogin').disabled = busy || authorizing;
    $('aosSyncLogin').textContent = authorizing ? 'Подключение…' : 'Подключить Google';
    $('aosSyncNow').hidden = !connected;
    $('aosSyncNow').disabled = busy || authorizing;
    $('aosSyncDisconnect').hidden = !accessToken;
    $('aosSyncDisconnect').disabled = busy || authorizing;
    $('aosResolveAccounts').hidden = !connected || busy || accountConflict?.sheetId !== cfg.spreadsheetId;
    renderGoalConflict(connected && !busy);
    const home=$('aosHomeGoogleLogin');
    if(home){
      home.disabled=busy||authorizing||!!gisLoading;
      home.dataset.connected=String(Boolean(connected));
      home.setAttribute('aria-label',connected?'Обновить данные Google':'Войти в Google');
      home.title=connected?'Обновить данные Google':'Войти в Google';
    }
  }
  function fromInputs() {
    const { clientId, spreadsheetId, goalsSpreadsheetId } = connectionInputs();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error('Введи полный OAuth Client ID (оканчивается на .apps.googleusercontent.com).');
    if (!/^[a-zA-Z0-9_-]{15,200}$/.test(spreadsheetId)) throw new Error('Вставь ссылку на Google Таблицу или её ID.');
    if (goalsSpreadsheetId && !/^[a-zA-Z0-9_-]{15,200}$/.test(goalsSpreadsheetId)) throw new Error('Укажи ссылку или ID таблицы «Цели 2027».');
    const includePlan = $('aosIncludePlan').checked;
    const targetChanged = clientId !== cfg.clientId || spreadsheetId !== cfg.spreadsheetId;
    const changed = targetChanged || includePlan !== Boolean(cfg.includePlan) || goalsSpreadsheetId !== (cfg.goalsSpreadsheetId || '');
    if (busy && changed) throw new Error('Дождись окончания текущей синхронизации.');
    if (targetChanged) {
      clearTabSession(); accessToken = ''; expiresAt = 0; liveEnabled = false; lastSynced = ''; lastVerifiedAt = ''; lastFailedFingerprint = '';
    }
    if (targetChanged || !includePlan) goalConflict = null;
    cfg = { clientId, spreadsheetId, includePlan, goalsSpreadsheetId, bodySheetId };
    if (changed || JSON.stringify(read(SETTINGS_KEY)) !== JSON.stringify(cfg)) {
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(cfg)); }
      catch { dataStorageWarning = 'Настройки Google не сохранились на устройстве.'; }
    }
  }
  let gisLoading;
  function ensureGIS() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (gisLoading) return gisLoading;
    gisLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      const finish = (error) => {
        clearTimeout(timer);
        script.onload = script.onerror = null;
        if (error) { script.remove(); reject(new Error(error)); }
        else resolve();
      };
      const timer = setTimeout(() => finish('Google не загрузился. Проверь интернет и повтори подключение.'), 12000);
      script.onload = () => finish(window.google?.accounts?.oauth2 ? '' : 'Вход Google недоступен. Повтори подключение.');
      script.onerror = () => finish('Не удалось загрузить вход Google. Проверь интернет и повтори подключение.');
      document.head.appendChild(script);
    }).finally(() => { gisLoading = null; updateDialogActions(); });
    updateDialogActions();
    return gisLoading;
  }
  async function login() {
    fromInputs();
    if (!window.google?.accounts?.oauth2) {
      status('Загрузка входа Google…');
      await ensureGIS();
      status('Google готов. Нажми «Подключить Google» ещё раз.');
      return;
    }
    status('Подключение к Google… После входа обновление данных будет автоматическим.');
    await new Promise((resolve,reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => finish(new Error('Google не ответил. Нажми «Подключить Google» повторно.')), 120000);
      try {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id:cfg.clientId,scope:SCOPE,
          error_callback: error => finish(new Error(error.type === 'popup_closed' ? 'Окно входа закрыто. Можно подключиться повторно.' : error.type === 'popup_failed_to_open' ? 'Google не открыл окно входа. Разреши всплывающие окна и повтори.' : 'Не удалось открыть окно входа Google.')),
          callback:response => {
            if (settled) return;
            if (response.error || !response.access_token) {
              finish(new Error(response.error_description || response.error || 'Вход отменён.'));return;
            }
            accessToken=response.access_token;
            expiresAt=Date.now()+(Math.max(60,Math.min(3600,Number(response.expires_in)||3600))-30)*1000;
            rememberTabSession();
            finish();
          }
        });
        tokenClient.requestAccessToken({ prompt: '' });
      } catch (err) {finish(err);}
    });
    liveEnabled = true;
    needsLogin = false;
    status('Доступ к Google получен. Проверяем запись данных…');
    refreshReadModels();
    await Promise.allSettled([refreshBody(true),sync(true)]);
  }
  async function googleApi(path, options = {}, spreadsheetId = cfg.spreadsheetId) {
    if (!accessToken || Date.now() >= expiresAt) throw new Error('Срок входа истёк. Нажми «Подключить Google» ещё раз.');
    const response = await fetch(API+encodeURIComponent(spreadsheetId)+path, {
      ...options,
      headers:{Authorization:'Bearer '+accessToken,...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}
    });
    if (!response.ok) {
      if(response.status===401){clearTabSession();liveEnabled=false;needsLogin=true;}
      let details='';try { details=(await response.json())?.error?.message||''; } catch (_) {}
      throw new Error('Google Sheets HTTP '+response.status+(details?': '+details:''));
    }
    return response.status===204?{}:response.json();
  }
  // Lock the private source to its SHA-256 fingerprint, not its public link.
  const BODY_SHEET_KEY = 'aos_body_sheet_id_v1';
  const BODY_SHEET_HASH = '9f1aa5df662309c8833fa6c0cbfe69812a16bf8f13cea46ee0ba5ed213610a00';
  const BODY_HEADERS = ['Дата','Вес, кг','Изменение к прошлому, кг','Изменение от старта, кг','Комментарий'];
  let bodySheetId = '';
  async function validBodySource(value){
    if(typeof value!=='string'||!/^[\w-]{15,200}$/.test(value))return false;
    try{const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')===BODY_SHEET_HASH;}catch(_){return false;}
  }
  async function restoreBodySource(){
    let old='',fragment='';
    try{old=localStorage.getItem(BODY_SHEET_KEY)||'';fragment=/^#body-sheet=([\w-]{15,200})$/.exec(location.hash)?.[1]||'';}catch(_){}
    for(const candidate of [old,savedConnection.bodySheetId,fragment]){
      if(await validBodySource(candidate)){bodySheetId=candidate;break;}
    }
    cfg={...cfg,bodySheetId};
    try{localStorage.setItem(SETTINGS_KEY,JSON.stringify(cfg));if(bodySheetId)localStorage.setItem(BODY_SHEET_KEY,bodySheetId);}catch(_){}
    if(fragment){try{history.replaceState(history.state,'',location.pathname+location.search);}catch(_){}}
    if($('aosGoogleBody'))$('aosGoogleBody').value=bodySheetId?'https://docs.google.com/spreadsheets/d/'+bodySheetId+'/edit':'';
    if($('aosBodySetupHint'))$('aosBodySetupHint').hidden=!!bodySheetId;
    return bodySheetId;
  }
  let bodyBusy = false, bodyTimer = 0, bodyMessage = '', bodyRequest=null;
  function bodyStatus(message) {
    bodyMessage=message;
    if ($('aosBodyStatus')) $('aosBodyStatus').textContent=message;
  }
  function bodyDate(value) {
    const s=String(value||'').trim();
    const m=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
    const iso=m?m[3]+'-'+m[2]+'-'+m[1]:s;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(iso)||!Number.isFinite(Date.parse(iso))||new Date(iso+'T00:00:00Z').toISOString().slice(0,10)!==iso)throw Error('Некорректная дата веса');
    return iso;
  }
  function bodyNumber(value) {
    return Number(String(value??'').trim().replace(',','.'));
  }
  const bodyKey = log => log.date+'|'+String(Number(log.weight));
  function parseBodyRows(values) {
    if(JSON.stringify(values[0]?.slice(0,5))!==JSON.stringify(BODY_HEADERS))throw Error('Проверь заголовки листа «Вес»');
    const seen=new Set(), logs=[];
    for(const row of values.slice(1)){
      if(!row.some(x=>String(x??'').trim()))continue;
      const date=bodyDate(row[0]),weight=bodyNumber(row[1]);
      if(!Number.isFinite(weight)||weight<30||weight>350)throw Error('Некорректный вес в таблице: '+date);
      const log={date,weight,change:bodyNumber(row[2])||0,notes:String(row[4]||'')};
      if(!seen.has(bodyKey(log))){seen.add(bodyKey(log));logs.push(log);}
    }
    return logs;
  }
  function refreshBody(force=false){
    if(bodyRequest)return bodyRequest;
    bodyRequest=performBodyRefresh(force).finally(()=>{bodyRequest=null;});
    return bodyRequest;
  }
  async function performBodyRefresh(force=false) {
    if(bodyBusy||!liveEnabled||!navigator.onLine||document.hidden||Date.now()>=expiresAt||typeof window.AlexanderSheetsBodyLogs!=='function')return;
    const token=accessToken;
    if(!bodySheetId){bodyStatus('Вес: источник не сохранён на устройстве. Открой персональную ссылку подключения.');return;}
    const sheetId=bodySheetId;
    const stillCurrent=()=>bodySheetId===sheetId&&accessToken===token&&liveEnabled;
    const range=encodeURIComponent("'Вес'!A:E");
    const path='/values/'+range;
    const readRows=async()=>parseBodyRows((await googleApi(path+'?valueRenderOption=FORMATTED_VALUE',{},sheetId)).values||[]);
    bodyBusy=true;
    bodyStatus('Вес: обновление…');
    try{
      let logs=await readRows();
      if(!stillCurrent())return;
      const known=new Set(logs.map(bodyKey));
      const local=window.AlexanderSheetsBodyLogs().filter(log=>!String(log.id).startsWith('sheets-weight:')&&!known.has(bodyKey(log))).sort((a,b)=>a.date.localeCompare(b.date));
      const additions=[];
      for(const log of local){
        if(known.has(bodyKey(log)))continue;
        const date=bodyDate(log.date),weight=bodyNumber(log.weight);
        if(!Number.isFinite(weight)||weight<30||weight>350)throw Error('Некорректный локальный вес');
        const ordered=logs.slice().sort((a,b)=>a.date.localeCompare(b.date));
        const first=ordered[0]?.weight??weight;
        const prev=ordered.filter(x=>x.date<=date).at(-1)?.weight;
        const delta=prev==null?'-':Math.round((weight-prev)*100)/100;
        const [y,m,d]=date.split('-');
        additions.push([d+'.'+m+'.'+y,weight,delta,Math.round((weight-first)*100)/100,String(log.notes||'')]);
        logs.push({date,weight,change:typeof delta==='number'?delta:0,notes:String(log.notes||'')});
        known.add(bodyKey(log));
      }
      if(additions.length){
        // Append only; no existing fitness or financial cells are overwritten.
        if(!stillCurrent())return;
        await googleApi(path+':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',{method:'POST',body:JSON.stringify({values:additions})},sheetId);
        logs=await readRows();
        const confirmed=new Set(logs.map(bodyKey));
        if(local.some(log=>!confirmed.has(bodyKey(log))))throw Error('Запись веса не подтверждена');
      }
      if(!stillCurrent())return;
      if(window.AlexanderSheetsImportBodyLogs(logs)!==true){bodyStatus('Вес: ожидает закрытия формы');return;}
      const last=logs.slice().reverse().sort((a,b)=>b.date.localeCompare(a.date))[0];
      bodyStatus(last?'Вес: '+String(last.weight).replace('.',',')+' кг · синхронизирован':'Вес: журнал пуст');
    }catch(error){if(stillCurrent())bodyStatus('Вес: '+error.message);}
    finally{bodyBusy=false;}
  }
  function queueBody(){
    if(!liveEnabled)return;
    clearTimeout(bodyTimer);bodyTimer=setTimeout(refreshBody,1000);
  }
  const quote = tab => "'"+tab.replace(/'/g,"''")+"'";
  async function ensureTabs(tabs) {
    const result=await googleApi('?fields=sheets.properties.title');
    const known = new Set((result.sheets||[]).map(item => item.properties?.title));
    const missing = tabs.filter(t=>!known.has(t.title));
    if (!missing.length)return;
    throw new Error('В таблице отсутствуют обязательные листы: ' + missing.map(tab => tab.title).join(', ') + '.');
  }
  function rangeParams(tabs, tail) {
    return tabs.map(t=>'ranges='+encodeURIComponent(quote(t.title)+'!'+tail)).join('&');
  }
  let accountConflict = null;
  let goalConflict = null;
  function comparisonRows(tab, rows) {
    const width = tab.headers.length;
    const normalized = normalizedRows(rows, width);
    if (tab.title === 'AOS_Счета' && normalized.length) {
      return [normalized[0], ...normalized.slice(1).map(row => row.slice(0, 7))
        .sort((a, b) => safe(a[0]).localeCompare(safe(b[0])))];
    }
    if(['AOS_Операции','AOS_Цели'].includes(tab.title)&&normalized.length)return [normalized[0],...normalized.slice(1).sort((a,b)=>safe(a[0]).localeCompare(safe(b[0])))];
    return normalized;
  }

  // Only column C of explicitly automatic local goals is derived from the
  // financial ledger. Compare the remaining fields for conflict detection.
  // Actual values are still used for writes, readback, and checkpoints.
  function goalConflictProjection(rows, autoIds) {
    if (!Array.isArray(rows)) return rows;
    return rows.map((row,index) => index > 0 && autoIds.has(safe(row[0])) &&
      typeof row[2] === 'number' && Number.isFinite(row[2])
      ? row.map((v,i) => i === 2 ? '__derived_financial_progress__' : v) : row);
  }
  function goalConflictInputs(incoming, desired, verified, goals) {
    const autoIds = new Set((goals || []).filter(g => ['capital','monthlyIncome'].includes(g.autoSource)).map(g => safe(g.id)));
    return [incoming,desired,verified].map(rows=>goalConflictProjection(rows,autoIds));
  }

  function normalizedRows(rows, width) {
    return rows.filter(row => row.some(value => safe(value).trim()))
      .map(row => Array.from({ length: width }, (_, index) => row[index] ?? ''));
  }

  function planOperationMerge(localRows, remoteRows, checkpointRows, knownLocalIds) {
  const map=rows=>{const out=new Map();for(const row of rows||[]){const id=String(row[0]??'').trim();if(!id||out.has(id)||id!==String(row[0]))throw Error('Пустой или повторяющийся ID операции.');out.set(id,row);}return out;};
  const local=map(localRows), remote=map(remoteRows), previous=map(checkpointRows||[]), known=new Set(knownLocalIds||[]);
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const imports=[];
  for(const [id,row] of remote){
    if(!local.has(id)){
      if(known.has(id)){
         if(previous.has(id)&&eq(row,previous.get(id)))continue;
         throw Error('Операция удалена на устройстве, но таблица изменилась: '+id+'. Проверь конфликт удаления.');
       }
      imports.push(row);continue;
    }
    const l=local.get(id), p=previous.get(id);
    if(eq(l,row))continue;
    if(p&&eq(row,p))continue;
    if(p&&eq(l,p)){imports.push(row);continue;}
    throw Error('Конфликт изменений операции '+id+'. Данные не перезаписаны.');
  }
  for(const [id] of local)if(!remote.has(id)&&previous.has(id))throw Error('Операция удалена в таблице: '+id+'. Проверь конфликт удаления.');
  return imports;
}

  // Allow convergent deletions while preserving genuine external edit conflicts.
  function safeRemoteTransition(incoming, desired, verified) {
  if (!Array.isArray(verified)) return false;
  const map = rows => new Map(rows.slice(1).map(row => [String(row[0]), JSON.stringify(row)]));
  const remote = map(incoming), local = map(desired), prior = map(verified);
  for (const [id, row] of remote) {
    if (prior.get(id) !== row && local.get(id) !== row) return false;
  }
  for (const [id] of prior) {
    if (!remote.has(id) && local.has(id)) return false;
  }
  return true;
}

  async function sync(force = false, audit = false, approvedAccounts = null, approvedGoals = null) {
    if (busy) { syncAgain = true; return; }
    if (!localPersisted) { status('Синхронизация приостановлена: устройство не подтвердило сохранение.', 'error'); return; }
    if (!liveEnabled || !cfg.spreadsheetId || !accessToken || Date.now() >= expiresAt) {
      clearTabSession();
      liveEnabled = false;
      needsLogin = true;
      status('Нажми «Подключить Google». Настройки уже сохранены.', 'error');
      finishSyncNotice(JSON.stringify(sheetPayload()), 'error', 'Войди через Google повторно');
      return;
    }
    const tabs = activeTabs();
    let data = sheetPayload();
    let fingerprint = JSON.stringify(data);
    if (!force && !audit && (fingerprint === lastSynced || fingerprint === lastFailedFingerprint)) return;
    busy = true;
    status('Проверяем состояние таблицы…');
    try {
      await ensureTabs(tabs);
      const query = rangeParams(tabs, 'A1:J') + '&valueRenderOption=UNFORMATTED_VALUE';
      const current = await googleApi('/values:batchGet?' + query);
      const before = current.valueRanges || [];
      goalConflict = null;
      const syncedAt = new Date().toISOString();
      const checkpoint = read(CHECKPOINT_KEY);
      const previous = checkpoint.sheetId === cfg.spreadsheetId ? (checkpoint.tabs || {}) : {};
      // Re-read local state after the network request: a local edit may have occurred.
      data = sheetPayload();
      const operationIndex = tabs.findIndex(t=>t.title==='AOS_Операции');
      const accountsIndex = tabs.findIndex(t=>t.title==='AOS_Счета');
      const operationsTab = tabs[operationIndex], accountsTab = tabs[accountsIndex];
      const operationRows = normalizedRows(before[operationIndex]?.values||[],operationsTab.headers.length);
      const accountRows = normalizedRows(before[accountsIndex]?.values||[],accountsTab.headers.length);
      for(const [tab, rows] of [[operationsTab,operationRows],[accountsTab,accountRows]]) {
        if(rows.length&&JSON.stringify(rows[0])!==JSON.stringify(tab.headers))throw Error('Заголовки «'+tab.title+'» отличаются. Синхронизация остановлена.');
      }
      const imported = planOperationMerge(data[operationIndex],operationRows.slice(1),previous[operationsTab.title]?.slice(1),checkpoint.sheetId===cfg.spreadsheetId?checkpoint.operationLocalIds:[]);
      const accountsBeforeImport = data[accountsIndex];
      let retainedRows = 0;
      if(imported.length){
        if(typeof window.AlexanderSheetsImportOperations!=='function')throw Error('Обнови приложение до версии с импортом операций.');
        retainedRows = window.AlexanderSheetsImportOperations(imported,accountRows.slice(1));
        data = sheetPayload();
      }
      fingerprint = JSON.stringify(data);
      const updates = tabs.map((tab, index) => {
        const existing = normalizedRows(before[index]?.values || [], tab.headers.length);
        if (existing.length && JSON.stringify(existing[0]) !== JSON.stringify(tab.headers))
          throw new Error('Заголовки «' + tab.title + '» отличаются. Синхронизация остановлена.');
        const oldIds = existing.slice(1).map(row => safe(row[0]).trim());
        const ids = data[index].map(row => safe(row[0]).trim());
        if (ids.some(id => !id) || new Set(ids).size !== ids.length || oldIds.some(id => !id) || new Set(oldIds).size !== oldIds.length)
          throw new Error('В «' + tab.title + '» обнаружены пустые или повторяющиеся ID.');
        const localIds = new Set(ids);
        const incomingGoals = tab.title === 'AOS_Цели' ? comparisonRows(tab, existing) : null;
        const desiredGoals = incomingGoals ? comparisonRows(tab, [tab.headers,...data[index]]) : null;
        const goalApproved = Boolean(incomingGoals && approvedGoals?.sheetId === cfg.spreadsheetId && JSON.stringify(approvedGoals.remote) === JSON.stringify(incomingGoals) && JSON.stringify(approvedGoals.local) === JSON.stringify(desiredGoals));
        const reportGoalConflict = () => { goalConflict = {sheetId:cfg.spreadsheetId,remote:incomingGoals,local:desiredGoals,remoteOnly:existing.slice(1).some(row=>!localIds.has(safe(row[0]).trim()))}; throw Error('«AOS_Цели»: есть расхождения. Сравни версии ниже.'); };
        const remoteOnly = existing.slice(1).filter(row => !localIds.has(safe(row[0]).trim()));
        const checkpointRows = previous[tab.title];
        const priorById = new Map((checkpointRows || []).slice(1).map(row => [safe(row[0]).trim(), row]));
        const comparableRow = row => tab.title === 'AOS_Счета' ? row.slice(0, 7) : row;
        // A remote row may be removed only if it was in the last verified snapshot
        // and its content has not changed since that snapshot.
        for (const row of remoteOnly) {
          const prior = priorById.get(safe(row[0]).trim());
          if (!prior || JSON.stringify(comparableRow(row)) !== JSON.stringify(comparableRow(prior))) {
            if (incomingGoals) reportGoalConflict();
            throw new Error('В «' + tab.title + '» есть новые или изменённые записи вне локальной копии. Синхронизация остановлена для защиты таблицы.');
          }
        }
        const values = [tab.headers, ...data[index].map(row => tab.title === 'AOS_Счета' ? [...row.slice(0, 7), syncedAt] : row)];
        const incoming = comparisonRows(tab, existing);
        const desired = comparisonRows(tab, values);
        const verified = checkpointRows;
        const [conflictIncoming, conflictDesired, conflictVerified] = incomingGoals
          ? goalConflictInputs(incoming, desired, verified, read(STATE_KEY).goals)
          : [incoming, desired, verified];
        const rowKey = row => JSON.stringify(row);
        const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
        const desiredById = new Map(conflictDesired.slice(1).map(row => [row[0], rowKey(row)]));
        const safeFirstSync = !conflictVerified && conflictIncoming.slice(1).every(row => desiredById.get(row[0]) === rowKey(row));
        // Operations have already passed the per-ID three-way conflict check.
        const isOperations = tab.title === 'AOS_Операции';
        // Current balance is derived from base balance and transactions. Accept only
        // consistent balances or a previously known balance when the account identity
        // and base balance are unchanged. Never silently accept a changed base.
        const derivedAccountsOnly = tab.title==='AOS_Счета' && incoming.length===desired.length
          && incoming.slice(1).every(row=>{
            const target=desired.slice(1).find(r=>r[0]===row[0]);
            const old=accountsBeforeImport.find(r=>r[0]===row[0]);
            const core=r=>r&&[r[0],r[1],r[2],r[3],r[5],r[6]];
            if(!target||!same(core(row),core(target)))return false;
            const related=operationRows.slice(1).filter(op=>op[6]===row[1]);
            if(related.some(op=>typeof op[4]!=='number'||!Number.isFinite(op[4])||!['Доход','Расход'].includes(op[2])))return false;
            const derived=Number(row[5])+related.reduce((sum,op)=>sum+(op[2]==='Доход'?op[4]:-op[4]),0);
            return Number.isFinite(derived)&&typeof row[4]==='number'&&
              (Math.abs(row[4]-derived)<0.005||(old&&same(core(row),core(old))&&Math.abs(row[4]-Number(old[4]))<0.005));
          });
        const convergedChanges = safeRemoteTransition(conflictIncoming, conflictDesired, conflictVerified);
        if (!isOperations && !derivedAccountsOnly && !safeFirstSync && !convergedChanges && !same(conflictIncoming, conflictVerified) && !same(conflictIncoming, conflictDesired)) {
          if (incomingGoals) {
            if (!goalApproved || remoteOnly.length) reportGoalConflict();
            try { localStorage.setItem('aos_goals_before_sheet_write_' + cfg.spreadsheetId, JSON.stringify({at:syncedAt,rows:existing})); }
            catch (_) { throw Error('Не удалось сохранить резервную копию целей Google. Запись остановлена.'); }
          } else {
          if (tab.title !== 'AOS_Счета') throw new Error('«' + tab.title + '» изменился вне приложения. Сверь данные в таблице перед повтором.');
          if (approvedAccounts?.sheetId !== cfg.spreadsheetId || !same(approvedAccounts.rows, existing)) {
            accountConflict = { sheetId: cfg.spreadsheetId, rows: existing };
            throw new Error('Счета в Google Таблицах отличаются от счетов на устройстве. Если верна версия на устройстве, выбери «Использовать счета с устройства».');
          }
          try { localStorage.setItem('aos_accounts_before_sync_' + cfg.spreadsheetId, JSON.stringify(existing)); }
          catch { throw new Error('Не удалось сохранить резервную копию счетов. Запись остановлена.'); }
          }
        }
        return { range: quote(tab.title) + '!A1', majorDimension: 'ROWS', values };
      });
      // Do not rewrite tabs whose content is already identical. Ignore account update timestamps.
      const changed = updates.filter((update,index)=>{
        const tab=tabs[index];
        return JSON.stringify(comparisonRows(tab,before[index]?.values||[]))!==JSON.stringify(comparisonRows(tab,update.values));
      });
      // For unchanged tabs, verify against the exact already-read rows (including timestamps).
      updates.forEach((update,index)=>{
        if(!changed.includes(update))update.values=normalizedRows(before[index]?.values||[],tabs[index].headers.length);
      });
      if(changed.length){
        // A value update must never replace a formula in a managed range.
        const formulaQuery = changed.map(update => {
          const index = updates.indexOf(update);
          const lastColumn = String.fromCharCode(64 + tabs[index].headers.length);
          const lastRow = Math.max(1,update.values.length,before[index]?.values?.length || 0);
          return 'ranges=' + encodeURIComponent(update.range + ':' + lastColumn + lastRow);
        }).join('&') + '&valueRenderOption=FORMULA';
        const formulaSnapshot = await googleApi('/values:batchGet?' + formulaQuery);
        if (formulaSnapshot.valueRanges?.some(range => range.values?.some(row => row.some(value => typeof value === 'string' && value.startsWith('='))))) {
          throw new Error('В изменяемом диапазоне есть формулы. Запись остановлена.');
        }
        // Recheck the remote snapshot and local fingerprint just before writing.
        const fresh=await googleApi('/values:batchGet?'+query);
        if(JSON.stringify(fresh.valueRanges||[])!==JSON.stringify(before)||JSON.stringify(sheetPayload())!==fingerprint)throw Error('Данные изменились во время проверки. Повтори синхронизацию.');
        status('Записываем данные в Google Таблицы…');
        // Explicit empty strings clear obsolete tail cells in the same values batch.
        // Never clear an entire tab or any columns beyond its managed schema.
        const writeData = changed.map(update => {
          const index = updates.indexOf(update);
          const width = tabs[index].headers.length;
          const oldHeight = (before[index]?.values || []).length;
          const padding = Array.from({length: Math.max(0, oldHeight - update.values.length)}, () => Array(width).fill(''));
          return {...update, values: [...update.values, ...padding]};
        });
        await googleApi('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: writeData }) });
      }
      const verified = changed.length ? await googleApi('/values:batchGet?' + query) : current;
      tabs.forEach((tab, index) => {
        const width = tab.headers.length;
        const actual = normalizedRows(verified.valueRanges?.[index]?.values || [], width);
        const expected = normalizedRows(updates[index].values, width);
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          throw new Error('Google вернул отличающиеся данные в «' + tab.title + '». Запись не подтверждена.');
      });
      const verifiedTabs = Object.fromEntries(tabs.map((tab, index) => [tab.title, comparisonRows(tab, updates[index].values)]));
      try { localStorage.setItem(CHECKPOINT_KEY, JSON.stringify({ sheetId: cfg.spreadsheetId, verifiedAt: syncedAt, operationLocalIds: data[operationIndex].map(row=>safe(row[0])), localFingerprint:fingerprint, tabs: { ...previous, ...verifiedTabs } })); }
      catch { throw new Error('Запись прочитана, но устройство не сохранило контрольную копию.'); }
      accountConflict = null;
      lastSynced = fingerprint;
      lastFailedFingerprint = '';
      lastRetainedRows = retainedRows;
      lastVerifiedAt = syncedAt;
      const time = new Date(syncedAt).toLocaleString('ru-RU');
      status('Запись проверена: ' + time + '. ' + (cfg.includePlan ? 'Финансы и план.' : 'Финансы.') + retainedSummary(retainedRows), 'success');
      finishSyncNotice(fingerprint, 'success');
    } catch (error) {
      lastSynced = '';
      lastFailedFingerprint = fingerprint;
      if (/401|403|истёк/.test(error.message)) {
        clearTabSession();
        liveEnabled = false;
        needsLogin = true;
      }
      status((needsLogin ? 'Нажми «Подключить Google». ' : '') + 'Запись не подтверждена. ' + error.message, 'error');
      finishSyncNotice(fingerprint, 'error', needsLogin ? 'Войди через Google повторно' : 'Открой настройки Google Таблиц');
    } finally {
      busy = false;
      if (statusNode) status(statusNode.textContent,statusNode.dataset.kind);
      if (syncAgain) { syncAgain = false; queueSync(); }
    }
  }
  function queueSync(){
    if(!liveEnabled||document.hidden||!localPersisted||!navigator.onLine)return;
    if(busy){syncAgain=true;return;}
    if(Date.now() >= expiresAt) {
      clearTabSession();
      liveEnabled=false;
      needsLogin=true;
      status('Google просит обновить доступ. Один раз нажми «Подключить Google». Новые записи останутся в Alexander OS.', 'error');
      finishSyncNotice(JSON.stringify(sheetPayload()), 'error', 'Войди через Google повторно');
      return;
    }
    clearTimeout(debounceTimer);
    debounceTimer=setTimeout(()=>sync(false),800);
  }
  function csv() {
    const rows=financePayload()[0];
    const quoteCsv=v=>'"'+safe(v).replace(/"/g,'""')+'"';
    const text='\ufeff'+[FINANCE_TABS[0].headers,...rows].map(r=>r.map(quoteCsv).join(';')).join('\r\n');
    const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='alexander-os-finance-'+new Date().toISOString().slice(0,10)+'.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    status('CSV выгружен из актуального состояния: '+rows.length+' операций.','success');
  }
  function renderGoalConflict(available) {
    const panel=$('aosGoalConflict');
    if (!panel) return;
    panel.hidden = !goalConflict || goalConflict.sheetId !== cfg.spreadsheetId || !cfg.includePlan;
    if (panel.hidden) return;
    const {remote,local,remoteOnly}=goalConflict;
    const maps=rows=>new Map(rows.slice(1).map(row=>[safe(row[0]),row]));
    const a=maps(remote),b=maps(local), lines=[];
    for(const id of new Set([...a.keys(),...b.keys()])) {
      const x=a.get(id),y=b.get(id);
      if(JSON.stringify(x)===JSON.stringify(y)) continue;
      lines.push(safe((x||y)[1])+' ['+id+']');
      if(!x||!y) {lines.push(x?'Только в Google':'Только на устройстве');continue;}
      remote[0].forEach((header,i)=>{if(i>0&&JSON.stringify(x[i])!==JSON.stringify(y[i]))lines.push(header+': Google «'+safe(x[i])+'» / устройство «'+safe(y[i])+'»');});
    }
    $('aosGoalDiff').textContent=lines.join('\n')||'Различается порядок строк или структура.';
    $('aosGoalsFromGoogle').disabled=!available;
    $('aosGoalsFromDevice').disabled=!available||remoteOnly;
  }
  async function importConflictGoals() {
    if(busy||!goalConflict||goalConflict.sheetId!==cfg.spreadsheetId||!cfg.includePlan) return;
    if(!confirm('Принять показанные значения Google для целей с одинаковыми ID и добавить цели из Google? Локальные цели без пары сохранятся. Автоматический прогресс продолжит рассчитываться из финансов.')) return;
    const conflict=goalConflict,tab=PLAN_TABS.find(t=>t.title==='AOS_Цели');
    busy=true;status('Проверяем версии целей перед импортом…');
    let done=false;
    try {
      const response=await googleApi('/values:batchGet?'+rangeParams([tab],'A1:J')+'&valueRenderOption=UNFORMATTED_VALUE');
      const remote=comparisonRows(tab,response.valueRanges?.[0]?.values||[]);
      const local=comparisonRows(tab,[tab.headers,...sheetPayload()[activeTabs().findIndex(t=>t.title===tab.title)]]);
      if(cfg.spreadsheetId!==conflict.sheetId||JSON.stringify(remote)!==JSON.stringify(conflict.remote)||JSON.stringify(local)!==JSON.stringify(conflict.local)) throw Error('Цели изменились. Нажми «Обновить сейчас» и проверь новые расхождения.');
      if(typeof window.AlexanderSheetsImportGoals!=='function') throw Error('Обнови приложение перед импортом целей.');
      const byId=new Map(local.slice(1).map(row=>[safe(row[0]),JSON.stringify(row)]));
      window.AlexanderSheetsImportGoals(remote.slice(1).filter(row=>byId.get(safe(row[0]))!==JSON.stringify(row)));
      goalConflict=null;done=true;
    }catch(e){status(e.message,'error');}
    finally{busy=false;updateDialogActions();}
    if(done) await sync(true);
  }
  function openDialog() {
    $('aosGoogleClient').value = cfg.clientId || '';
    $('aosGoogleSheet').value = FINANCE_SHEET_URL;
    $('aosGoogleGoals').value = 'https://docs.google.com/spreadsheets/d/'+cfg.goalsSpreadsheetId+'/edit';
    $('aosGoogleBody').value=bodySheetId?'https://docs.google.com/spreadsheets/d/'+bodySheetId+'/edit':'';
    $('aosBodySetupHint').hidden=!!bodySheetId;
    bodyStatus(bodyMessage||(bodySheetId?'Вес: источник сохранён':'Вес: требуется персональная ссылка подключения'));
    $('aosIncludePlan').checked = !!cfg.includePlan;
    $('aosSyncSettings').open = !cfg.clientId || !cfg.spreadsheetId || !bodySheetId;
    $('aosSyncTools').open = false;
    updateDialogActions();
    if (!dialog.open) dialog.showModal();
    if (cfg.clientId && navigator.onLine && !window.google?.accounts?.oauth2) {
      ensureGIS().catch(error => { if (dialog.open && !authorizing) status(error.message,'error'); });
    }
    if (busy) return;
    const details = window.AlexanderSheetsStatus();
    const last = retainedSummary(lastRetainedRows).trim();
    if (needsLogin || cfg.clientId && !details.connected) {
      status('Нажми «Подключить Google». Настройки уже сохранены.');
    } else if (statusNode.dataset.kind === 'error') {
      return;
    } else if (details.verifiedAt) {
      status(details.current ? (last || 'Данные подтверждены.') : 'Текущие изменения ещё не подтверждены.', details.current ? 'success' : '');
    } else if (details.connected) {
      if (statusNode.dataset.kind !== 'error') status('Доступ получен. Подтверждения записи пока нет.');
    } else {
      status('Укажи параметры таблицы для подключения.');
    }
  }
  function setup() {
    if (!$('aosSheetTrigger'))return;
    dialog=document.createElement('dialog'); dialog.className='aos-sync-dialog';dialog.id='aosSyncDialog';dialog.setAttribute('aria-labelledby','aosSyncTitle');
    dialog.innerHTML=`
      <div class="aos-sync-panel">
        <header class="aos-sync-head">
          <h2 id="aosSyncTitle">Синхронизация Google</h2>
          <button id="aosSyncClose" type="button" aria-label="Закрыть">✕</button>
        </header>
        <div class="aos-sync-state" id="aosSyncStatus" role="status" aria-live="polite"></div>
        <p id="aosSyncLast" class="aos-sync-status-line"></p>
        <p id="aosSyncPending" class="aos-sync-status-line"></p>
        <p id="aosReadModelStatus" class="aos-sync-status-line" aria-live="polite"></p>
        <p id="aosBodyStatus" class="aos-sync-status-line" aria-live="polite"></p>
        <details id="aosSyncSettings" class="aos-sync-details">
          <summary>Настройки подключения</summary>
          <div class="aos-sync-fields">
            <label class="aos-sync-label">OAuth Client ID
              <input id="aosGoogleClient" type="text" readonly inputmode="none" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="…apps.googleusercontent.com">
            </label>
            <label class="aos-sync-label">Ссылка или ID таблицы
              <input id="aosGoogleSheet" type="text" readonly inputmode="none" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://docs.google.com/spreadsheets/d/…">
            </label>
            <label class="aos-sync-label">Таблица «Цели 2027»
              <input id="aosGoogleGoals" type="text" readonly inputmode="none" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Ссылка или ID отдельной таблицы">
            </label>
            <label class="aos-sync-label">Таблица «Питание и тренировки»<input id="aosGoogleBody" type="text" readonly inputmode="none" autocomplete="off" placeholder="Не подключена"></label><p id="aosBodySetupHint" hidden class="aos-sync-status-line">Для нового устройства открой персональную ссылку подключения.</p><p class="aos-sync-status-line">Источники закреплены и не редактируются.</p>
            <label class="aos-sync-check"><input id="aosIncludePlan" type="checkbox">Синхронизировать задачи, проекты, цели, желания и мечты</label>
          </div>
        </details>
        <div class="aos-sync-primary">
          <button type="button" class="ios-cta" id="aosSyncLogin">Подключить Google</button>
          <button type="button" class="ios-cta" id="aosSyncNow" hidden>Обновить сейчас</button>
          <button type="button" id="aosResolveAccounts" hidden>Использовать счета с устройства</button>
          <div id="aosGoalConflict" hidden class="aos-sync-fields">
            <strong>Расхождения целей</strong><div id="aosGoalDiff" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:34vh;overflow:auto"></div>
            <button type="button" id="aosGoalsFromGoogle">Принять цели из Google</button>
            <button type="button" id="aosGoalsFromDevice">Использовать цели с устройства</button>
            <p>Ни одна версия не заменяется без твоего выбора. Перед заменой сохраняется резервная копия. Цели, которые есть только на устройстве, при импорте не удаляются.</p>
          </div>
        </div>
        <details id="aosSyncTools" class="aos-sync-details">
          <summary>Экспорт и управление</summary>
          <div class="aos-sync-fields">
            <button type="button" id="aosSyncCSV">Скачать CSV</button>
            <button type="button" id="aosSyncDisconnect" hidden>Отключить Google</button>
            <p>После входа операции загружаются из таблицы при открытии и обновлении, автоматически проверяются раз в минуту. При конфликте изменения не перезаписываются. Если доступ истечёт, войди повторно.</p>
          </div>
        </details>
      </div>`;
    document.body.append(dialog);
    statusNode=$('aosSyncStatus');
    $('aosIncludePlan').checked=!!cfg.includePlan;
    $('aosSheetTrigger').addEventListener('click',openDialog);
    $('aosSyncClose').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
    $('aosIncludePlan').addEventListener('change', () => {
      const { clientId, spreadsheetId } = connectionInputs();
      if (!clientId || !spreadsheetId || clientId !== cfg.clientId || spreadsheetId !== cfg.spreadsheetId) return;
      try {
        fromInputs();
        queueSync();
      } catch (error) {
        $('aosIncludePlan').checked = !!cfg.includePlan;
        status(error.message, 'error');
      }
    });
    // Home shortcut: OAuth directly from the user gesture, never open the settings dialog.
    $('aosHomeGoogleLogin')?.addEventListener('click',async()=>{
      if(busy||authorizing)return;
      if(!navigator.onLine){showSyncNotice('Google','Нет подключения к интернету','error');return;}
      if(!window.google?.accounts?.oauth2 && !window.AlexanderSheetsStatus().connected){
        try{await ensureGIS();showSyncNotice('Google','Вход готов. Нажми значок ещё раз.','pending');}
        catch(e){showSyncNotice('Google',e.message,'error');}
        return;
      }
      authorizing=true;
      updateDialogActions();
      try{
        if(window.AlexanderSheetsStatus().connected){
          refreshReadModels();
          await Promise.allSettled([refreshBody(true),sync(true)]);
        }else{
          await login();
        }
        const result=window.AlexanderSheetsStatus();
        if(result.current&&!result.error)showSyncNotice('Google','Синхронизация завершена','success');
        else if(result.connected)showSyncNotice('Google подключён',result.error?statusNode.textContent:'Проверяем данные',result.error?'error':'pending');
        else showSyncNotice('Google',statusNode.textContent,'error');
      }catch(e){status(e.message,'error');showSyncNotice('Google',e.message,'error');}
      finally{authorizing=false;status(statusNode.textContent,statusNode.dataset.kind);}
    });
    $('aosSyncLogin').addEventListener('click',async()=>{
      if (busy || authorizing) return;
      authorizing = true;
      updateDialogActions();
      try { await login(); }
      catch (e) { status(e.message,'error'); }
      finally { authorizing = false; status(statusNode.textContent,statusNode.dataset.kind); }
    });
    $('aosSyncNow').addEventListener('click',async()=>{try{fromInputs();if(!liveEnabled)throw new Error('Сначала войди через Google.');refreshReadModels();await Promise.allSettled([refreshBody(true),sync(true)]);}catch(e){status(e.message,'error');}});
    $('aosResolveAccounts').addEventListener('click', () => {
      if (!accountConflict || !confirm('Заменить счета в Google Таблицах счетами с этого устройства? Текущие строки будут сохранены в резервной копии на устройстве.')) return;
      sync(true, false, accountConflict);
    });
    $('aosGoalsFromGoogle').addEventListener('click', importConflictGoals);
    $('aosGoalsFromDevice').addEventListener('click', () => {
      if (busy || !goalConflict || goalConflict.remoteOnly || !confirm('Записать показанные цели устройства в Google? Текущие строки Google будут сохранены в локальной резервной копии.')) return;
      sync(true,false,null,goalConflict);
    });
    $('aosSyncCSV').addEventListener('click',csv);
    $('aosSyncDisconnect').addEventListener('click',()=>{if(accessToken&&window.google?.accounts?.oauth2)google.accounts.oauth2.revoke(accessToken,()=>{});clearTabSession();accessToken='';expiresAt=0;lastSynced='';lastVerifiedAt='';liveEnabled=false;status('Google отключён. Локальные данные не удалены.','success');});
    observedPayload = JSON.stringify(sheetPayload());
    window.addEventListener('aos-finance-changed',onLocalFinanceChanged);
    window.addEventListener('aos-finance-changed',queueBody);
    // A finance change is emitted by the installed Storage.setItem safeguard,
    // so the update is scheduled automatically without the Refresh button.

    window.addEventListener('aos-finance-updated',queueSync);
    window.addEventListener('storage',e=>{if(e.key===STATE_KEY){inMemoryFinance=null;queueSync();}});
    let lastRemoteAudit=0;
    function auditRemote(){
      refreshBody();
      if(!liveEnabled||document.hidden||busy||!localPersisted||Date.now()-lastRemoteAudit<15000)return;
      lastRemoteAudit=Date.now();
      refreshReadModels();
      sync(false,true);
    }
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)auditRemote();});
    window.addEventListener('pageshow',auditRemote);
    window.addEventListener('online', () => {
      auditRemote();
      status(statusNode.textContent,statusNode.dataset.kind);
      queueSync();
    });
    window.addEventListener('offline', () => status(statusNode.textContent,statusNode.dataset.kind));
    // Poll while open and authenticated; iOS suspends background timers.
    setInterval(auditRemote,60000);
    setInterval(queueSync,7000);
    setInterval(refreshBody,15000);
    document.getElementById('modal')?.addEventListener('close',()=>queueBody());
    bodyStatus('Вес: проверяем сохранённый источник…');
    status('Настройки Google закреплены.');
    window.addEventListener('hashchange',()=>{if(!bodySheetId)restoreBodySource().then(()=>{if(bodySheetId){bodyStatus('Вес: источник сохранён');if(liveEnabled)refreshBody(true);}});});
    restoreBodySource().then(()=>{
      bodyStatus(bodySheetId?'Вес: источник сохранён':'Вес: требуется персональная ссылка подключения');
      if(restoreTabSession()){
        status('Восстановлена сессия Google. Проверяем данные…');
        if(navigator.onLine){refreshReadModels();refreshBody(true);sync(true,true);}
      }else if(navigator.onLine)ensureGIS().catch(()=>{});
    });
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup,{once:true});else setup();
})();
