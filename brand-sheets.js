/* Alexander OS | Sheets Sync Rescue 15.8.5 (2026-10-24)
 * Drop-in replacement for repository-root brand-sheets.js.
 * OAuth runs in the browser. Plan fields are sent only when enabled for the configured sheet.
 * This module never deletes local transactions, accounts, notes or passwords.
 */
(() => {
  'use strict';
  const VERSION = '2.1.1-review';
  const STATE_KEY = 'alexander_os_v1';
  const SETTINGS_KEY = 'aos_gsheets_sync_v1';
  const CHECKPOINT_KEY = 'aos_sheets_review_checkpoint_v1';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const FINANCE_TABS = [
    { title: 'AOS_Операции', headers: ['ID','Дата','Тип','Название','Сумма ₽','Категория','Счёт','Обязательность','Контекст','Создано'] },
    { title: 'AOS_Переводы', headers: ['ID','Дата','Откуда','Куда','Сумма ₽','Создано'] },
    { title: 'AOS_Обязательства', headers: ['ID','Тип','Название','Сумма ₽','Срок','Статус'] },
    { title: 'AOS_Счета', headers: ['ID','Название счёта','Тип','Назначение','Текущий баланс ₽','Базовый баланс ₽','Основной','Обновлено'] }
  ];
  const PLAN_TABS = [
    { title: 'AOS_Задачи', headers: ['ID','Название','ID проекта','Приоритет','Срок','Статус'] },
    { title: 'AOS_Проекты', headers: ['ID','Название','Статус','Ожидаемая сумма ₽','Следующее действие'] },
    { title: 'AOS_Цели', headers: ['ID','Название','Текущий прогресс','Цель','Срок','Единица','Следующее действие'] }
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
  let cfg = read(SETTINGS_KEY);
  const restoredCheckpoint = read(CHECKPOINT_KEY);
  let accessToken = '', expiresAt = 0, tokenClient = null, busy = false;
  let liveEnabled = false, lastSynced = '', lastVerifiedAt = restoredCheckpoint.sheetId === cfg.spreadsheetId ? restoredCheckpoint.verifiedAt || '' : '', debounceTimer = 0, dialog, statusNode;
  let inMemoryFinance = null, localPersisted = true, dataStorageWarning = '';
  let needsLogin = false;
  let syncAgain = false;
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
    return [transactions, transfers, obligations, accounts];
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
      goals
    ];
  }

  window.AlexanderSheetsStatus = () => {
    const connected = Boolean(liveEnabled && accessToken && cfg.spreadsheetId && Date.now() < expiresAt);
    return { connected, verifiedAt: lastVerifiedAt, current: localPersisted && connected && !!lastSynced && lastSynced === JSON.stringify(sheetPayload()) };
  };

  function status(message, kind = '') {
    window.dispatchEvent(new Event('aos:sheets-status'));
    if (!statusNode) return;
    statusNode.textContent = message;
    statusNode.dataset.kind = kind;
  }
  function fromInputs() {
    const clientId = $('aosGoogleClient').value.trim();
    const rawId = $('aosGoogleSheet').value.trim();
    const match = rawId.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    const spreadsheetId = match ? match[1] : rawId;
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error('Введи полный OAuth Client ID (оканчивается на .apps.googleusercontent.com).');
    if (!/^[a-zA-Z0-9_-]{15,200}$/.test(spreadsheetId)) throw new Error('Вставь ссылку на Google Таблицу или её ID.');
    const includePlan = $('aosIncludePlan').checked;
    const targetChanged = clientId !== cfg.clientId || spreadsheetId !== cfg.spreadsheetId;
    const changed = targetChanged || includePlan !== Boolean(cfg.includePlan);
    if (busy && changed) throw new Error('Дождись окончания текущей синхронизации.');
    if (targetChanged) {
      accessToken = ''; expiresAt = 0; liveEnabled = false; lastSynced = ''; lastVerifiedAt = '';
    }
    cfg = { clientId, spreadsheetId, includePlan };
    if (changed) {
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(cfg)); }
      catch { dataStorageWarning = 'Настройки Google не сохранились на устройстве.'; }
    }
  }
  async function ensureGIS() {
    if (window.google?.accounts?.oauth2) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Google Identity Services не загружен. Проверь интернет.'));
      document.head.appendChild(script);
    });
    if (!window.google?.accounts?.oauth2) throw new Error('Google Identity Services недоступен.');
  }
  async function login() {
    fromInputs();
    await ensureGIS();
    status('Подключение к Google… После входа обновление данных будет автоматическим.');
    await new Promise((resolve,reject) => {
      try {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id:cfg.clientId,scope:SCOPE,callback:response => {
            if (response.error || !response.access_token) {
              reject(new Error(response.error_description || response.error || 'Вход отменён.'));return;
            }
            accessToken=response.access_token;
            expiresAt=Date.now()+(Math.max(60,Number(response.expires_in)||3600)-30)*1000;
            resolve();
          }
        });
        tokenClient.requestAccessToken({ prompt: '' });
      } catch (err) {reject(err);}
    });
    liveEnabled = true;
    needsLogin = false;
    status('Доступ к Google получен. Проверяем запись данных…');
    await sync(true);
  }
  async function googleApi(path, options = {}) {
    if (!accessToken || Date.now() >= expiresAt) throw new Error('Срок входа истёк. Нажми «Войти через Google» ещё раз.');
    const response = await fetch(API+encodeURIComponent(cfg.spreadsheetId)+path, {
      ...options,
      headers:{Authorization:'Bearer '+accessToken,...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}
    });
    if (!response.ok) {
      let details='';try { details=(await response.json())?.error?.message||''; } catch (_) {}
      throw new Error('Google Sheets HTTP '+response.status+(details?': '+details:''));
    }
    return response.status===204?{}:response.json();
  }
  const quote = tab => "'"+tab.replace(/'/g,"''")+"'";
  async function ensureTabs(tabs) {
    const result=await googleApi('?fields=sheets.properties.title');
    const known = new Set((result.sheets||[]).map(item => item.properties?.title));
    const missing = tabs.filter(t=>!known.has(t.title));
    if (!missing.length)return;
    await googleApi(':batchUpdate',{method:'POST',body:JSON.stringify({requests:missing.map(t=>({addSheet:{properties:{title:t.title}}}))})});
  }
  function rangeParams(tabs, tail) {
    return tabs.map(t=>'ranges='+encodeURIComponent(quote(t.title)+'!'+tail)).join('&');
  }
  function comparisonRows(tab, rows) {
    const width = tab.headers.length;
    const normalized = normalizedRows(rows, width);
    if (tab.title === 'AOS_Счета') return normalized.map((row, index) => index === 0 ? row : row.slice(0, -1));
    return normalized;
  }

  function normalizedRows(rows, width) {
    return rows.filter(row => row.some(value => safe(value).trim()))
      .map(row => Array.from({ length: width }, (_, index) => row[index] ?? ''));
  }

  async function sync(force = false, audit = false) {
    if (busy) { syncAgain = true; return; }
    if (!localPersisted) { status('Синхронизация приостановлена: устройство не подтвердило сохранение.', 'error'); return; }
    if (!liveEnabled || !cfg.spreadsheetId || !accessToken || Date.now() >= expiresAt) {
      liveEnabled = false;
      needsLogin = true;
      status('Нажми «Войти через Google». Настройки уже сохранены.', 'error');
      return;
    }
    const tabs = activeTabs();
    const data = sheetPayload();
    const fingerprint = JSON.stringify(data);
    if (!force && !audit && fingerprint === lastSynced) return;
    busy = true;
    status('Проверяем состояние таблицы…');
    try {
      await ensureTabs(tabs);
      const query = rangeParams(tabs, 'A1:J') + '&valueRenderOption=UNFORMATTED_VALUE';
      const current = await googleApi('/values:batchGet?' + query);
      const before = current.valueRanges || [];
      const syncedAt = new Date().toISOString();
      const checkpoint = read(CHECKPOINT_KEY);
      const previous = checkpoint.sheetId === cfg.spreadsheetId ? (checkpoint.tabs || {}) : {};
      const updates = tabs.map((tab, index) => {
        const existing = normalizedRows(before[index]?.values || [], tab.headers.length);
        if (existing.length && JSON.stringify(existing[0]) !== JSON.stringify(tab.headers))
          throw new Error('Заголовки «' + tab.title + '» отличаются. Синхронизация остановлена.');
        const oldIds = existing.slice(1).map(row => safe(row[0]).trim());
        const ids = data[index].map(row => safe(row[0]).trim());
        if (ids.some(id => !id) || new Set(ids).size !== ids.length || oldIds.some(id => !id) || new Set(oldIds).size !== oldIds.length)
          throw new Error('В «' + tab.title + '» обнаружены пустые или повторяющиеся ID.');
        const localIds = new Set(ids);
        if (oldIds.some(id => !localIds.has(id)))
          throw new Error('В «' + tab.title + '» есть записи вне локальной копии. Синхронизация остановлена для защиты таблицы.');
        const values = [tab.headers, ...data[index].map(row => tab.title === 'AOS_Счета' ? [...row.slice(0, 7), syncedAt] : row)];
        const incoming = comparisonRows(tab, existing);
        const desired = comparisonRows(tab, values);
        const verified = previous[tab.title];
        const rowKey = row => JSON.stringify(row);
        const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
        const desiredById = new Map(desired.slice(1).map(row => [row[0], rowKey(row)]));
        const safeFirstSync = !verified && incoming.slice(1).every(row => desiredById.get(row[0]) === rowKey(row));
        if (!safeFirstSync && !same(incoming, verified) && !same(incoming, desired))
          throw new Error('«' + tab.title + '» изменился вне приложения. Сверь данные в таблице перед повтором.');
        return { range: quote(tab.title) + '!A1', majorDimension: 'ROWS', values };
      });
      status('Записываем данные в Google Таблицы…');
      await googleApi('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: updates }) });
      const verified = await googleApi('/values:batchGet?' + query);
      tabs.forEach((tab, index) => {
        const width = tab.headers.length;
        const actual = normalizedRows(verified.valueRanges?.[index]?.values || [], width);
        const expected = normalizedRows(updates[index].values, width);
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          throw new Error('Google вернул отличающиеся данные в «' + tab.title + '». Запись не подтверждена.');
      });
      const verifiedTabs = Object.fromEntries(tabs.map((tab, index) => [tab.title, comparisonRows(tab, updates[index].values)]));
      try { localStorage.setItem(CHECKPOINT_KEY, JSON.stringify({ sheetId: cfg.spreadsheetId, verifiedAt: syncedAt, tabs: { ...previous, ...verifiedTabs } })); }
      catch { throw new Error('Запись прочитана, но устройство не сохранило контрольную копию.'); }
      lastSynced = fingerprint;
      lastVerifiedAt = syncedAt;
      const time = new Date(syncedAt).toLocaleString('ru-RU');
      status('Запись проверена: ' + time + '. ' + (cfg.includePlan ? 'Финансы и план.' : 'Финансы.'), 'success');
    } catch (error) {
      lastSynced = '';
      if (/401|403|истёк/.test(error.message)) {
        liveEnabled = false;
        needsLogin = true;
      }
      status((needsLogin ? 'Нажми «Войти через Google». ' : '') + 'Запись не подтверждена. ' + error.message, 'error');
    } finally {
      busy = false;
      if (syncAgain) { syncAgain = false; queueSync(); }
    }
  }
  function queueSync(){
    if(!liveEnabled||document.hidden||!localPersisted)return;
    if(busy){syncAgain=true;return;}
    if(Date.now() >= expiresAt) {
      liveEnabled=false;
      needsLogin=true;
      status('Google просит обновить доступ. Один раз нажми «Войти через Google». Новые записи останутся в Alexander OS.', 'error');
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
  function openDialog() {
    $('aosGoogleClient').value = cfg.clientId || '';
    $('aosGoogleSheet').value = cfg.spreadsheetId || '';
    $('aosIncludePlan').checked = !!cfg.includePlan;
    if (!dialog.open) dialog.showModal();
    if (busy) return;
    const details = window.AlexanderSheetsStatus();
    const last = details.verifiedAt ? ' Последняя проверенная запись: ' + new Date(details.verifiedAt).toLocaleString('ru-RU') + '.' : '';
    if (needsLogin || cfg.clientId && !details.connected) {
      status('Нажми «Войти через Google». Настройки уже сохранены.' + last);
    } else if (statusNode.dataset.kind === 'error') {
      return;
    } else if (details.verifiedAt) {
      status(details.current ? last.trim() : 'Текущие изменения ещё не подтверждены.' + last, details.current ? 'success' : '');
    } else if (details.connected) {
      if (statusNode.dataset.kind !== 'error') status('Доступ получен. Подтверждения записи пока нет.');
    } else {
      status('Укажи OAuth Client ID и тестовую таблицу, затем нажми «Войти через Google».');
    }
  }
  function setup() {
    if (!$('aosSheetTrigger'))return;
    dialog=document.createElement('dialog'); dialog.className='aos-sync-dialog';dialog.id='aosSyncDialog';
    dialog.innerHTML=`<div class="aos-sync-panel"><header class="aos-sync-head"><div><h2>Google Таблицы</h2><small>Sync Rescue ${VERSION}</small><p>Доходы, расходы, переводы, обязательства и балансы всех счетов. Автоотправка при сохранении. План включается отдельно.</p></div><button id="aosSyncClose" type="button" aria-label="Закрыть">✕</button></header><label class="aos-sync-label">OAuth Client ID<input id="aosGoogleClient" type="text" inputmode="url" autocomplete="off" placeholder="…apps.googleusercontent.com"></label><label class="aos-sync-label">Ссылка на Google Таблицу<input id="aosGoogleSheet" type="text" autocomplete="off" placeholder="https://docs.google.com/spreadsheets/d/…"></label><label><input id="aosIncludePlan" type="checkbox"> Синхронизировать задачи, проекты и цели</label><div class="aos-sync-actions"><button type="button" id="aosSyncLogin">Войти через Google</button><button type="button" id="aosSyncNow">Обновить сейчас</button><button type="button" id="aosSyncCSV">Скачать CSV</button><button type="button" id="aosSyncDisconnect">Отключить</button></div><div class="aos-sync-state" id="aosSyncStatus" role="status" aria-live="polite"></div><p class="aos-sync-note">После входа в Google изменения передаются автоматически. Каждый час при открытом приложении проверяем Google Таблицу, а при возвращении в приложение проверяем пропущенные изменения. Веб-версия Google требует повторного нажатия «Войти» после завершения сессии или истечения доступа. Закрывать приложение можно: записи остаются в локальном хранилище. Сохранение не заменяет резервную копию. При закрытом iPhone фоновая отправка не работает.</p></div>`;
    document.body.append(dialog);statusNode=$('aosSyncStatus');
    const style=document.createElement('style');style.id='aosSyncRescueStyle';style.textContent=`
      .aos-sync-dialog{box-sizing:border-box;width:min(92vw,540px);max-width:540px;max-height:min(85dvh,790px);overflow-y:auto;overscroll-behavior:contain;border:1px solid #333;border-radius:24px;background:#111414;color:#f5f7f5;padding:0;box-shadow:0 24px 90px #0009;}
      .aos-sync-dialog::backdrop{background:#000b;}
      .aos-sync-dialog *, .aos-sync-dialog *::before{box-sizing:border-box;}
      .aos-sync-dialog .aos-sync-panel{padding:22px;display:grid;gap:16px;min-width:0;}
      .aos-sync-dialog .aos-sync-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;}
      .aos-sync-dialog h2{font-size:23px;margin:0;color:#fff;}
      .aos-sync-dialog .aos-sync-head p{color:#abb2ae;font-size:13px;line-height:1.45;margin:6px 0 0;}
      .aos-sync-dialog .aos-sync-head small{font-size:11px;color:#B9FD50;}
      .aos-sync-dialog #aosSyncClose{flex-shrink:0;width:42px;height:42px;border-radius:12px;background:#222;color:#fff;border:1px solid #444;}
      .aos-sync-dialog .aos-sync-label{display:grid;gap:7px;font-size:13px;color:#c9d0cc;min-width:0;}
      .aos-sync-dialog input:not([type=checkbox]){display:block;width:100%;min-width:0;max-width:100%;padding:14px;border:1px solid #404747;border-radius:12px;background:#1b2220;color:#fff;font:400 16px/1.3 system-ui;}
      .aos-sync-dialog .aos-sync-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;min-width:0;}
      .aos-sync-dialog .aos-sync-actions button{min-width:0;min-height:44px;padding:10px 8px;white-space:normal;word-break:normal;border:0;border-radius:10px;font:700 13px/1.25 system-ui;background:#B9FD50;color:#111;}
      .aos-sync-dialog .aos-sync-actions button:nth-child(n+3){background:#26312b;color:#d8eddf;border:1px solid #45564b;}
      .aos-sync-dialog .aos-sync-state{padding:12px;border-radius:12px;font-size:13px;line-height:1.5;background:#1b2820;color:#e2f1e6;overflow-wrap:anywhere;}
      .aos-sync-dialog .aos-sync-state[data-kind="error"]{background:#361c1c;color:#ffb2b2;}
      .aos-sync-dialog .aos-sync-note{font-size:11px;line-height:1.6;color:#9ca9a2;margin:0;}
      @media(max-width:380px){.aos-sync-dialog .aos-sync-panel{padding:16px;}.aos-sync-dialog .aos-sync-actions{grid-template-columns:1fr 1fr;}}
    `;document.head.append(style);
    $('aosSheetTrigger').addEventListener('click',openDialog);
    $('aosSyncClose').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
    $('aosIncludePlan').addEventListener('change', () => { try { fromInputs(); } catch (error) { status(error.message, 'error'); } });
    $('aosSyncLogin').addEventListener('click',async()=>{try{await login();}catch(e){status(e.message,'error');}});
    $('aosSyncNow').addEventListener('click',async()=>{try{fromInputs();if(!liveEnabled)throw new Error('Сначала войди через Google.');await sync(true);}catch(e){status(e.message,'error');}});
    $('aosSyncCSV').addEventListener('click',csv);
    $('aosSyncDisconnect').addEventListener('click',()=>{if(accessToken&&window.google?.accounts?.oauth2)google.accounts.oauth2.revoke(accessToken,()=>{});accessToken='';expiresAt=0;lastSynced='';lastVerifiedAt='';liveEnabled=false;status('Google отключён. Локальные данные не удалены.','success');});
    window.addEventListener('aos-finance-changed',queueSync);
    // A finance change is emitted by the installed Storage.setItem safeguard,
    // so the update is scheduled automatically without the Refresh button.

    window.addEventListener('aos-finance-updated',queueSync);
    window.addEventListener('storage',e=>{if(e.key===STATE_KEY){inMemoryFinance=null;queueSync();}});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)queueSync();});
    window.addEventListener('pageshow',queueSync);
    window.addEventListener('online',queueSync);
    // Every hour, verify the Google copy even when local data has not changed.
    // iOS suspends timers when the PWA is closed or backgrounded.
    setInterval(()=>{if(liveEnabled&&!document.hidden)sync(false,true);},60*60*1000);
    setInterval(queueSync,7000);
    window.dispatchEvent(new Event('aos:sheets-status'));
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup,{once:true});else setup();
})();
