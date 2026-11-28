// Generated from the AI reader and renderer in Alexander OS 2.1.22, commit aed0b13.
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const cfg = { spreadsheetId: '10s5KwOTc6tY5NwgD737IpDPo0yKfEM_tkqXQaGJJFeU' };
  const scope = 'https://www.googleapis.com/auth/spreadsheets.readonly';
  let accessToken = '', expiresAt = 0;
  window.AlexanderSheetsStatus = () => ({ connected: Boolean(accessToken && Date.now() < expiresAt) });
  const googleApi = async path => {
    const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(cfg.spreadsheetId) + path;
    const response = await fetch(url, { method: 'GET', cache: 'no-store', headers: { Authorization: 'Bearer ' + accessToken } });
    if (response.status === 401 || response.status === 403) {
      accessToken = '';
      $('#previewLogin').hidden = false;
    }
    if (!response.ok) throw new Error('Google Sheets HTTP ' + response.status);
    return response.json();
  };
  const AI_RESULTS = 'AOS_AI_Результаты';
  const AI_HEADERS = ['ID','Дата и время проверки','AI-специалист','Направление','Источник данных','Период анализа','Подтверждённый факт','Вывод','Риск или возможность','Рекомендация','Приоритет','Статус','Следующая проверка','Подтверждение исполнения'];
  const safe = v => String(v == null ? '' : v);
  const quote = tab => "'"+tab.replace(/'/g,"''")+"'";
  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' })[char]);
  function normalizedRows(rows, width) {
    return rows.filter(row => row.some(value => safe(value).trim()))
      .map(row => Array.from({ length: width }, (_, index) => row[index] ?? ''));
  }

  window.AlexanderReadAIResults = async () => {
    if (!window.AlexanderSheetsStatus().connected) return { state: 'disconnected' };
    const target = cfg.spreadsheetId;
    const meta = await googleApi('?fields=sheets.properties.title');
    if (cfg.spreadsheetId !== target) throw new Error('Таблица изменилась во время чтения.');
    if (!meta.sheets?.some(sheet => sheet.properties?.title === AI_RESULTS)) return { state: 'missing' };
    const query = new URLSearchParams({ ranges: quote(AI_RESULTS) + '!A1:N', valueRenderOption: 'FORMATTED_VALUE' });
    const result = await googleApi('/values:batchGet?' + query);
    if (cfg.spreadsheetId !== target) throw new Error('Таблица изменилась во время чтения.');
    const rows = normalizedRows(result.valueRanges?.[0]?.values || [], AI_HEADERS.length);
    if (!rows.length || JSON.stringify(rows[0]) !== JSON.stringify(AI_HEADERS)) throw new Error('Заголовки листа результатов AI отличаются.');
    const idCounts = new Map();
    for (const [id] of rows.slice(1)) {
      const key = safe(id).trim();
      idCounts.set(key, (idCounts.get(key) || 0) + 1);
    }
    let skipped = 0;
    const records = rows.slice(1).flatMap(([id, checkedAt, specialist, direction, source, period, fact, conclusion, signal, recommendation, priority, status, nextCheck, evidence]) => {
      const key = safe(id).trim();
      if (!key || idCounts.get(key) !== 1 || !safe(specialist).trim() || !safe(fact).trim() ||
          !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(checkedAt) || !Number.isFinite(Date.parse(checkedAt)) || Date.parse(checkedAt) > Date.now() + 300000) {
        skipped += 1;
        return [];
      }
      return [{ id: key, checkedAt, specialist, direction, source, period, fact, conclusion, signal, recommendation, priority, status, nextCheck, evidence }];
    });
    return { state: 'ok', skipped, records: records.sort((a, b) => Date.parse(b.checkedAt) - Date.parse(a.checkedAt)).slice(0, 10) };
  };

  let aiResultsRequest = 0;
  async function loadAssistantResults() {
    const output = $('#aiResults');
    const button = $('#reloadAIResults');
    if (!output || !button) return;
    const request = ++aiResultsRequest;
    button.disabled = true;
    output.textContent = 'Читаем результаты…';
    try {
      const result = await window.AlexanderReadAIResults?.();
      if (request !== aiResultsRequest) return;
      if (!result || result.state === 'disconnected') output.textContent = 'Войдите в Google, чтобы прочитать результаты.';
      else if (result.state === 'missing') output.textContent = 'Лист результатов AI ещё не создан.';
      else if (!result.records.length) output.textContent = result.skipped ? 'Записи есть, но ни одна не прошла проверку.' : 'На листе пока нет проверенных результатов.';
      else output.innerHTML = result.records.map(item => `<article class="aos-ai-result">
        <small>${escapeHtml(item.specialist)} · ${new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' }).format(new Date(item.checkedAt))} МСК</small>
        ${(Date.now() - Date.parse(item.checkedAt) > 7 * 86400000 || (item.nextCheck && Date.parse(item.nextCheck) < Date.now())) && !['Подтверждено','Закрыто'].includes(item.status) ? '<p class="ios-tool-note">Требуется свежая проверка</p>' : ''}
        ${[['Направление', item.direction], ['Источник', item.source], ['Период', item.period], ['Факт', item.fact],
          ['Вывод', item.conclusion], ['Риск или возможность', item.signal], ['Рекомендация', item.recommendation],
          ['Приоритет', item.priority], ['Статус', item.status], ['Следующая проверка', item.nextCheck], ['Подтверждение', item.evidence]]
          .filter(([, value]) => value).map(([label, value]) => `<p><b>${label}</b> · ${escapeHtml(value)}</p>`).join('')}
      </article>`).join('') + (result.skipped ? `<p class="home-empty">Пропущено некорректных записей: ${result.skipped}.</p>` : '');
    } catch (error) {
      if (request === aiResultsRequest) output.textContent = 'Не удалось прочитать результаты AI. ' + error.message;
    } finally {
      if (request === aiResultsRequest) button.disabled = false;
    }
  }


  const login = $('#previewLogin');
  const input = $('#previewClient');
  try { input.value = JSON.parse(localStorage.getItem('aos_gsheets_sync_v1') || '{}').clientId || ''; } catch {}
  login.addEventListener('click', () => {
    const clientId = input.value.trim();
    const output = $('#aiResults');
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      output.textContent = 'Укажите OAuth Client ID из настроек Google Таблиц в приложении.';
      return;
    }
    if (!window.google?.accounts?.oauth2) {
      output.textContent = 'Google ещё не загрузился. Проверьте подключение и повторите.';
      return;
    }
    try {
      google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope,
        include_granted_scopes: false,
        callback: response => {
          if (response.error || !response.access_token) {
            output.textContent = 'Google не подтвердил доступ к таблице.';
            return;
          }
          accessToken = response.access_token;
          expiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
          login.hidden = true;
          loadAssistantResults();
        },
        error_callback: () => { output.textContent = 'Окно входа закрыто или заблокировано браузером.'; }
      }).requestAccessToken({ prompt: '' });
    } catch {
      output.textContent = 'Не удалось открыть вход в Google.';
    }
  });
  $('#reloadAIResults').addEventListener('click', () => {
    if (!window.AlexanderSheetsStatus().connected) login.hidden = false;
    loadAssistantResults();
  });
})();
