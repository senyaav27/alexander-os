/* Run with Node 22+ and Chromium: AOS_BROWSER=/path/to/chromium node tests/mobile-acceptance.mjs */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, extname } from 'node:path';
import { once } from 'node:events';

const root = resolve(import.meta.dirname, '..');
const output = process.env.AOS_SCREENSHOTS;
const browser = process.env.AOS_BROWSER || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
const waitTime = ms => new Promise(resolve => setTimeout(resolve, ms));
const profile = await mkdtemp(resolve(tmpdir(), 'aos-mobile-'));
const mime = { '.js': 'application/javascript', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
  if (!file.startsWith(root + '/')) { response.writeHead(403).end(); return; }
  try { const data = await readFile(file); response.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' }).end(data); }
  catch { response.writeHead(404).end(); }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const chrome = spawn(browser, ['--headless=new', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
let socket;
try {
  let tab;
  for (let i = 0; i < 180 && !tab; i++) {
    try {
      const [port] = (await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
      [tab] = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    } catch { await waitTime(100); }
  }
  assert.ok(tab?.webSocketDebuggerUrl, 'Chromium CDP unavailable');
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let serial = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
    socket.send(JSON.stringify({ id, method, params }));
  });
  const js = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = async expression => {
    for (let i = 0; i < 180; i++) {
      if (await js(expression)) return;
      await waitTime(80);
    }
    throw new Error('Timeout: ' + expression + '\n' + exceptions.join('\n'));
  };
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const set = (selector, value) => js(`(() => {const input = document.querySelector(${JSON.stringify(selector)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', {bubbles:true}));})()`);
  const getText = selector => js(`document.querySelector(${JSON.stringify(selector)}).textContent.trim().replace(/\\s+/g, ' ')`);
  const state = () => js("JSON.parse(localStorage.getItem('alexander_os_v1'))");
  async function shot(name) {
    if (!output) return;
    await wait("!document.querySelector('#appSplash') || getComputedStyle(document.querySelector('#appSplash')).visibility==='hidden' || !document.querySelector('#appSplash').offsetWidth");
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(output, name + '.png'), Buffer.from(data, 'base64'));
  }

  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://*', 'http://localhost:*'] });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Moscow' });
  await send('Emulation.setDeviceMetricsOverride', { width: 402, height: 874, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 62, bottom: 34, left: 0, right: 0, topMax: 62, bottomMax: 34, leftMax: 0, rightMax: 0 } }).catch(() => {});
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.hostname === '127.0.0.1') {
      const NativeDate = Date;
      const fixed = '2026-11-28T10:30:00+03:00';
      window.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [fixed])); }
      };
      const key = 'alexander_os_v1';
      if (!sessionStorage.getItem('aosQaSeed')) {
        const tx = (id,type,amount,date,category) => ({id,type,amount,date,category,title:id,accountId:'main'});
        localStorage.setItem(key, JSON.stringify({version:14.3, profile:{monthlyExpenseLimit:50000,cushionTarget:150000},
          accounts:[{id:'main',name:'Основной баланс',type:'card',baseBalance:14527.31,balance:14527.31,isDefault:true},
            {id:'reserve',name:'Подушка',type:'savings',purpose:'cushion',baseBalance:75000,balance:75000}],
          transactions:[tx('oct-income','income',1000,'2026-10-10','salary'),tx('oct-expense','expense',300,'2026-10-11','transport'),
            tx('nov-income','income',100,'2026-11-05','salary'),tx('nov-expense','expense',40,'2026-11-06','cafes'),
            tx('week-expense','expense',30,'2026-11-25','groceries')],
          accountTransfers:[], obligations:[], tasks:[{id:'late',title:'Синтетическая просроченная задача',due:'2026-11-27',status:'todo',priority:'high'}],
          projects:[{id:'qa-project',name:'Синтетический проект',value:1234,status:'active',next:'Проверить таблицу'}],goals:[],habits:[]}));
        localStorage.setItem('aos_gsheets_sync_v1',JSON.stringify({clientId:'isolated.apps.googleusercontent.com',spreadsheetId:'isolated-test-sheet-not-real',includePlan:true}));
        sessionStorage.setItem('aosQaSeed','1');
      }
      const nativeSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v){
        if (k === key && window.qaQuota) throw new DOMException('Synthetic quota', 'QuotaExceededError');
        return nativeSet.call(this,k,v);
      };
      window.alert = () => {};
      window.confirm = () => true;
      window.google = {accounts:{oauth2:{initTokenClient: options => ({requestAccessToken: () => options.callback({access_token:'fake-only',expires_in:3600})}),revoke:()=>{}}}};
      const nativeFetch = window.fetch.bind(window);
      window.fetch = async (input, options = {}) => {
        const url = new URL(String(input), location);
        if (url.origin !== 'https://sheets.googleapis.com') return nativeFetch(input,options);
        if (!url.pathname.includes('/isolated-test-sheet-not-real') || options.headers?.Authorization !== 'Bearer fake-only') throw new Error('Unexpected Sheets target');
        const sheets = JSON.parse(sessionStorage.getItem('qaSheets') || '{}');
        const rangeName = raw => raw.match(/^'([^']+)'!/)[1];
        let result = {};
        if (window.qaRevoke) return Response.json({error:{message:'Synthetic revoked token'}},{status:401});
        if (url.searchParams.get('fields')) result = {sheets:Object.keys(sheets).map(title=>({properties:{title}}))};
        else if (url.pathname.endsWith('/values:batchGet')) {
          result = {valueRanges:url.searchParams.getAll('ranges').map(range=>({range,values:structuredClone(sheets[rangeName(range)]||[])}))};
          if (window.qaRaceRead && url.searchParams.getAll('ranges').length > 1 && --window.qaRaceRead === 0) {
            sheets.AOS_Операции[1][4] = 777.25;
            sessionStorage.setItem('qaSheets', JSON.stringify(sheets));
            result.valueRanges[0].values[1][4] = 777.25;
          }
          if (window.qaCorruptOnce && window.qaWrote) {
            window.qaCorruptOnce=false;
            result.valueRanges[0].values[1][4]=999999;
          }
        } else if (url.pathname.endsWith('/values:batchUpdate')) {
          for (const entry of JSON.parse(options.body).data) sheets[rangeName(entry.range)] = entry.values;
          sessionStorage.setItem('qaSheets',JSON.stringify(sheets));
          window.qaWrote=true;
        } else if (url.pathname.endsWith(':batchUpdate')) {
          for (const request of JSON.parse(options.body).requests) sheets[request.addSheet.properties.title] ||= [];
          sessionStorage.setItem('qaSheets',JSON.stringify(sheets));
        } else throw new Error('Unhandled Sheets method '+url.pathname);
        return Response.json(result);
      };
      Object.defineProperty(Navigator.prototype,'share',{configurable:true,value:async ({files})=>{
        if (window.qaCancelShare) throw new DOMException('Cancelled','AbortError');
        window.qaReport = await files[0].text();
        window.qaFilename = files[0].name;
      }});
      Object.defineProperty(Navigator.prototype,'canShare',{configurable:true,value:()=>true});
    }` });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "if (location.protocol === 'http:') sessionStorage.qaLoads = Number(sessionStorage.qaLoads || 0) + 1;" });
  await send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/' });
  await wait("document.querySelector('#homeQuickIncome') && navigator.serviceWorker.controller");
  await wait("!document.querySelector('#appSplash') || getComputedStyle(document.querySelector('#appSplash')).visibility==='hidden'");
  assert.equal(await js('Number(sessionStorage.qaLoads)'), 1, 'service worker installation must not reload the startup screen');
  const initial = await state();
  assert.equal(await js("document.querySelectorAll('.app-shell button[data-go=assistant]').length"), 1);
  await js('window.scrollTo(0,document.documentElement.scrollHeight)');
  assert.equal(await js("getComputedStyle(document.querySelector('#floatingAdd')).display==='none' || document.querySelector('#floatingAdd').getAttribute('aria-hidden')==='true'"), true);
  assert.equal(await js("!!document.querySelector('#senyaavAiHome')"), false);
  assert.equal(await js("document.querySelector('#app').lastElementChild.getBoundingClientRect().bottom <= document.querySelector('.bottom-nav').getBoundingClientRect().top"), true);
  await js('window.scrollTo(0,0)');
  await click('#globalAdd');
  assert.equal(await getText('#modalTitle'), 'Добавить');
  await click('#modalCancel');
  assert.match(await getText('[aria-labelledby=homeUpcomingTitle]'), /Просрочено/);
  await click('.home-plan-link');
  assert.match(await getText('#app'), /Сегодня · Приоритеты.*На сегодня задач нет.*Просрочено/);
  await click('[data-screen=dashboard]');
  await click('#homeBalanceVisibility');
  assert.equal(await js("Array.from(document.querySelectorAll('.home-today strong')).every(node=>node.textContent==='••••')"), true);
  await click('#homeBalanceVisibility');

  await click('#homeQuickIncome');
  assert.equal(await js("document.activeElement.matches('input,textarea,select')"), false);
  assert.equal(await js("document.querySelector('#modal [name=amount]').inputMode"), 'decimal');
  assert.equal(await js("Array.from(document.querySelectorAll('[data-ios-operation]')).map(x=>x.textContent).join(',')"), 'Доход,Расход,Перевод');
  await click('#modalSubmit');
  assert.equal((await state()).transactions.length, initial.transactions.length);
  await set('[name=amount]', '0');
  await set('[name=category]', 'salary');
  await click('#modalSubmit');
  assert.match(await getText('#homeOperationError'), /больше нуля/);
  await set('[name=amount]', '17,25');
  await click('[data-ios-operation=expense]');
  assert.equal(await js("document.querySelector('#modal [name=amount]').value"), '17,25');
  assert.match(await getText('#modalBody'), /Все категории/);
  await click('[data-ios-operation=transfer]');
  assert.equal(await js("document.querySelector('#modal [name=amount]').value"), '17,25');
  await send('Page.reload');
  await wait("document.querySelector('#homeQuickIncome')");
  await click('#homeQuickIncome');
  assert.equal(await js("document.querySelector('#modal [name=amount]').value"), '17,25');
  await click('#modalCancel');
  await click('#homeQuickIncome');
  assert.equal(await js("document.querySelector('#modal [name=amount]').value"), '');
  await set('[name=amount]', '500,00');
  await set('[name=category]', 'salary');
  await click('#operationFieldsToggle');
  assert.equal(await js("!document.querySelector('#operationFields').hidden"), true);
  await set('[name=title]', 'QA synthetic income');
  await shot('acceptance-operation');
  await js('window.qaQuota=true');
  await click('#modalSubmit');
  assert.equal((await state()).transactions.length, initial.transactions.length);
  assert.match(await getText('#homeOperationError'), /не удалось записать/i);
  await js('window.qaQuota=false');
  await js("const save=document.querySelector('#modalSubmit');save.click();save.click()");
  await click('#homeQuickExpense');
  await set('[name=amount]', '250');
  await set('[name=category]', 'groceries');
  await set('[name=title]', 'QA synthetic expense');
  await click('#modalSubmit');
  const after = await state();
  assert.equal(after.transactions.length, initial.transactions.length + 2);
  assert.equal(Math.round((after.accounts[0].balance - initial.accounts[0].balance) * 100), 25000);
  assert.deepEqual(after.transactions.slice(-2).map(tx => [tx.type, tx.amount]), [['income',500],['expense',250]]);
  assert.deepEqual(await js("Array.from(document.querySelectorAll('.home-today strong')).map(n=>n.textContent)"), ['+500 ₽','-250 ₽','+250 ₽']);
  await waitTime(2300);
  await shot('acceptance-home');

  await click('[data-screen=finance]');
  assert.equal(await js("document.querySelector('#app').firstElementChild.classList.contains('finance-tabs')"), true);
  assert.equal(await js("document.querySelectorAll('[data-finance-tab-jump]').length"), 0);
  await click('[data-finance-tab=operations]');
  await click('#globalAdd');
  await shot('quick-add-menu');
  await click('[data-quick=expense]');
  assert.equal(await getText('#modalTitle'), 'Новая операция');
  assert.match(await getText('.ios-operation-categories'), /Продукты.*Транспорт.*Такси/);
  assert.equal(await js("document.querySelector('.ios-operation-context input').getBoundingClientRect().bottom <= document.querySelector('.ios-operation-context select').getBoundingClientRect().top"), true);
  assert.equal(await js("new Set([...document.querySelectorAll('#modal .field input,#modal .field select,.expense-category-chip')].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect().height)).size"), 1);
  await shot('operation-compact');
  await click('#modalClose');
  await click('[data-finance-tab=overview]');
  assert.match(await getText('.ios-budget-values'), /Потрачено за месяц.*320 ₽.*Лимит на месяц.*50 000 ₽/);
  await shot('finance-budget-labels');
  for (const [period, values] of Object.entries({day:['500 ₽','250 ₽'],week:['500 ₽','280 ₽'],month:['600 ₽','320 ₽'],year:['1 600 ₽','620 ₽']})) {
    await click('[data-ios-finance-period='+period+']');
    const actual = await js("Array.from(document.querySelectorAll('.ios-stat strong')).map(e=>e.textContent.replace(/\\s+/g,' '))");
    assert.equal(await js("document.querySelectorAll('.finance-balance-summary').length"), 0);
    assert.deepEqual(actual, values, period);
    assert.match(await getText('.ios-panel-heading h2'), /^Расходы$/);
  }
  assert.match(await getText('.finance-period-title'), /2026/);
  assert.match(await getText('.ios-category-list'), /Транспорт/);
  await js("const yearSlider=document.querySelector('.expense-trend-slider');yearSlider.value=9;yearSlider.dispatchEvent(new Event('input',{bubbles:true}));");
  assert.equal(await getText('[data-trend-amount]'), '300 ₽');
  await click('[data-ios-finance-period=day]');
  assert.equal(await getText('[data-trend-amount]'), '250 ₽');
  assert.equal(await js("document.querySelectorAll('#expenseTrend polyline, #expenseTrend input').length"), 0);
  await js("const chart=document.querySelector('#expenseTrend'); chart.scrollIntoView({block:'center'})");
  await shot('expense-trend-single');
  await click('[data-ios-finance-period=week]');
  assert.equal(await js("!!document.querySelector('#expenseTrend polyline')"), true);
  await click('[data-ios-finance-period=month]');
  await click('#editExpenseLimit');
  await set('[name=expenseLimit]', '300.25');
  await click('#modalSubmit');
  assert.match(await getText('.ios-budget-values'), /300,25 ₽/);
  assert.match(await getText('#app'), /Сверх лимита: 19,75 ₽/);
  await shot('finance-expense-limit');
  await js("{const month=document.querySelector('#financeMonthPicker');month.value='2026-10';month.dispatchEvent(new Event('change'))}");
  assert.match(await getText('.ios-budget-values'), /50 000 ₽/);
  await js("{const month=document.querySelector('#financeMonthPicker');month.value='2026-11';month.dispatchEvent(new Event('change'))}");
  assert.match(await getText('.ios-budget-values'), /300,25 ₽/);

  await click('[data-screen=dashboard]');
  await click('#aosSheetTrigger');
  await click('#aosSyncLogin');
  await wait("window.AlexanderSheetsStatus().current");
  await click('#aosSyncClose');
  await click('#homeQuickTransfer');
  await set('[name=amount]', '100,25');
  await click('#modalSubmit');
  const transferred = await state();
  assert.equal(transferred.transactions.length, after.transactions.length);
  assert.equal(transferred.accountTransfers.length, 1);
  assert.equal(Math.round((after.accounts[0].balance - transferred.accounts[0].balance)*100), 10025);
  assert.equal(Math.round((transferred.accounts[1].balance - after.accounts[1].balance)*100), 10025);
  assert.equal(Math.round(transferred.accounts.reduce((s,a)=>s+a.balance,0)*100), Math.round(after.accounts.reduce((s,a)=>s+a.balance,0)*100));
  assert.equal(await getText('.home-today .home-overview-divider strong'), '+250 ₽');

  await click('#homeQuickTask');
  await set('#modal [name=title]', 'QA synthetic task');
  await click('#modalSubmit');
  await click('[data-screen=growth]');
  await click('#addGoal');
  await set('#modal [name=title]', 'QA synthetic goal');
  await set('#modal [name=current]', '89.31');
  await set('#modal [name=target]', '100');
  await set('#modal [name=unit]', '₽');
  await click('#modalSubmit');
  assert.match(await getText('.ios-goal-row'), /89%.*89,31 ₽.*100 ₽/);
  await click('[data-goal-view=wish]');
  await click('#iosAddLifeItem');
  await set('#modal [name=title]', 'QA synthetic wish');
  await set('#modal [name=budget]', '1200');
  await set('#modal [name=savedAmount]', '250.25');
  await click('#modalSubmit');
  assert.match(await getText('.ios-goal-row'), /Накоплено 250,25 ₽/);
  await click('[data-goal-view=dream]');
  await click('#iosAddLifeItem');
  await set('#modal [name=title]', 'QA synthetic dream');
  await click('#modalSubmit');
  await click('[data-goal-view=goals]');
  await click('.edit-goal');
  assert.equal(await js("document.querySelector('#modal [name=current]').value"), '89.31');
  await click('#modalClose');
  await js('window.scrollTo(0, document.documentElement.scrollHeight)');
  await waitTime(120);
  assert.equal(await js("document.querySelector('#floatingAdd').getAttribute('aria-hidden')"), 'true');
  await click('#aosSheetTrigger');
  await click('#aosSyncNow');
  await wait("window.AlexanderSheetsStatus().current && JSON.parse(sessionStorage.qaSheets)['AOS_Цели']?.some(row=>row.includes('QA synthetic goal'))");
  const sheetRows = () => js("JSON.parse(sessionStorage.qaSheets)");
  assert.equal((await sheetRows())['AOS_Желания_и_мечты'].find(row => row[1] === 'QA synthetic wish')[9], 250.25);
  await js(`(() => {
    const sheets = JSON.parse(sessionStorage.qaSheets);
    sheets.AOS_AI_Результаты = [
      ['ID','Дата и время проверки','AI-специалист','Направление','Источник данных','Период анализа','Подтверждённый факт','Вывод','Риск или возможность','Рекомендация','Приоритет','Статус','Следующая проверка','Подтверждение исполнения'],
      ['qa-ai-1','2026-11-28T09:00:00+03:00','QA специалист','Финансы','Тестовая таблица','Ноябрь','QA подтверждённый факт','','','QA рекомендация','Средний','Новый','','']
    ];
    sessionStorage.qaSheets = JSON.stringify(sheets);
  })()`);
  await click('[data-screen=assistant]');
  await click('#reloadAIResults');
  await wait("document.querySelector('#aiResults').textContent.includes('QA подтверждённый факт')");
  await shot('acceptance-ai-results');
  await js(`(() => {
    const sheets = JSON.parse(sessionStorage.qaSheets);
    const row = sheets.AOS_AI_Результаты[1];
    row[1] = '2026-11-15T09:00:00+03:00';
    row[9] = 'QA обновлённая рекомендация';
    sheets.AOS_AI_Результаты.push(['bad-id','не дата','QA специалист','','','','Лишняя строка']);
    sessionStorage.qaSheets = JSON.stringify(sheets);
  })()`);
  await click('#aosSheetTrigger');
  await click('#aosSyncNow');
  await wait("document.querySelector('#aiResults').textContent.includes('QA обновлённая рекомендация')");
  assert.match(await getText('#aiResults'), /Требуется свежая проверка/);
  assert.match(await getText('#aiResults'), /Пропущено некорректных записей: 1/);
  assert.equal((await sheetRows()).AOS_AI_Результаты[1][9], 'QA обновлённая рекомендация');
  const beforeRace = await sheetRows();
  await js('window.qaRaceRead=2');
  await click('#aosSyncNow');
  await wait("document.querySelector('#aosSyncStatus').textContent.includes('изменилась во время сверки')");
  assert.equal((await sheetRows()).AOS_Операции[1][4],777.25);
  await js(`sessionStorage.qaSheets=${JSON.stringify(JSON.stringify(beforeRace))}`);
  await click('#aosSyncClose');


  let sheets = await sheetRows();
  assert.equal(sheets['AOS_Операции'].length, after.transactions.length + 1);
  assert.equal(sheets['AOS_Переводы'].length, 2);
  assert.equal(sheets['AOS_Желания_и_мечты'].filter(row => row[1] === 'QA synthetic dream' && row[2] === 'dream').length, 1);
  assert.deepEqual(sheets['AOS_Лимиты'].slice(1), [['default','По умолчанию',50000],['2026-11','2026-11',300.25]]);
  assert.equal(sheets['AOS_Задачи'].filter(row=>row.includes('QA synthetic task')).length,1);
  assert.equal(sheets['AOS_Проекты'].filter(row=>row.includes('Синтетический проект')).length,1);
  assert.equal(sheets['AOS_Цели'].filter(row=>row.includes('QA synthetic goal')).length,1);
  assert.deepEqual(sheets['AOS_Цели'].find(row=>row.includes('QA synthetic goal')).slice(2,4), [89.31,100]);
  await send('Page.reload');
  await wait("document.querySelector('#homeQuickIncome')");
  assert.equal((await state()).transactions.length, after.transactions.length);
  await click('#aosSheetTrigger');
  assert.match(await getText('#aosSyncStatus'), /Настройки уже сохранены/);
  assert.deepEqual(await js("['aosSyncSettings','aosSyncTools'].map(id => document.getElementById(id).open)"), [false, false]);
  assert.equal(await js("document.querySelector('#aosSyncNow').hidden"), true);
  await shot('sheets-sign-in');
  await click('#aosSyncSettings summary');
  assert.equal(await js("document.querySelector('#aosIncludePlan').checked"), true);
  await click('#aosSyncSettings summary');
  await click('#aosSyncTools summary');
  assert.equal(await js("document.querySelector('#aosSyncCSV').checkVisibility()"), true);
  await click('#aosSyncTools summary');
  await js('window.qaWrote=false; window.qaCorruptOnce=true');
  await click('#aosSyncLogin');
  await wait("document.querySelector('#aosSyncStatus').textContent.includes('отличающиеся данные')");
  assert.equal(await js('window.AlexanderSheetsStatus().current'), false);
  await click('#aosSyncNow');
  await wait("window.AlexanderSheetsStatus().current");
  assert.equal(await js("document.querySelector('#aosSyncLogin').hidden"), true);
  await shot('sheets-connected');
  sheets = await sheetRows();
  for (const rows of Object.values(sheets)) assert.equal(new Set(rows.slice(1).map(row=>row[0])).size,rows.length-1);
  await js(`(() => { const remote=JSON.parse(sessionStorage.qaSheets);remote['AOS_Операции'].push(['remote-only','2026-10-12','Расход','Только в таблице',42,'groceries','Основной баланс','','','']);sessionStorage.qaSheets=JSON.stringify(remote); })()`);
  for (let i = 0; i < 2; i++) {
    await click('#aosSyncNow');
    await wait("!document.querySelector('#aosSyncNow').disabled && document.querySelector('#aosSyncStatus').textContent.includes('Записей только в таблице: 1')");
    assert.equal((await sheetRows())['AOS_Операции'].filter(row=>row[0] === 'remote-only').length, 1);
    assert.equal((await state()).transactions.length, after.transactions.length);
  }
  await js(`(() => { const remote=JSON.parse(sessionStorage.qaSheets);remote['AOS_Операции'][1][4]=991;sessionStorage.qaSheets=JSON.stringify(remote); })()`);
  await click('#aosSyncNow');
  await wait("document.querySelector('#aosSyncStatus').textContent.includes('вне приложения')");
  assert.equal((await sheetRows())['AOS_Операции'][1][4], 991);
  await js(`sessionStorage.qaSheets=${JSON.stringify(JSON.stringify(sheets))}`);
  await js(`(() => { const remote=JSON.parse(sessionStorage.qaSheets);remote['AOS_Счета'][1][4]=991;sessionStorage.qaSheets=JSON.stringify(remote); })()`);
  await click('#aosSyncNow');
  await wait("!document.querySelector('#aosResolveAccounts').hidden");
  assert.equal((await sheetRows())['AOS_Счета'][1][4], 991);
  await click('#aosResolveAccounts');
  await wait("window.AlexanderSheetsStatus().current");
  assert.equal(await js("JSON.parse(localStorage.getItem('aos_accounts_before_sync_isolated-test-sheet-not-real'))[1][4]"), 991);
  assert.equal((await sheetRows())['AOS_Счета'][1][4], (await state()).accounts[0].balance);
  assert.equal((await sheetRows()).AOS_AI_Результаты[1][0], 'qa-ai-1');
  await js(`(() => {
    const sheets = JSON.parse(sessionStorage.qaSheets);
    sheets.AOS_Задачи.push(['remote-task-1','QA импорт','','medium','2026-11-28','todo']);
    sessionStorage.qaSheets = JSON.stringify(sheets);
  })()`);
  await click('#aosSyncTools summary');
  await click('#aosImportTasks');
  await wait("document.querySelector('#aosSyncStatus').textContent.includes('Задачи сохранены на устройстве: 1')");
  assert.equal((await state()).tasks.filter(item => item.id === 'remote-task-1').length, 1);
  await wait("!document.querySelector('#aosImportTasks').disabled");
  await click('#aosImportTasks');
  await wait("document.querySelector('#aosSyncStatus').textContent.includes('Новых задач для импорта нет')");
  assert.equal((await state()).tasks.filter(item => item.id === 'remote-task-1').length, 1);

  await click('#aosSyncNow');
  await wait("window.AlexanderSheetsStatus().current");
  assert.equal((await sheetRows()).AOS_Задачи.filter(row => row[0] === 'remote-task-1').length, 1);
  await js('window.qaRevoke=true');
  await click('#aosSyncNow');
  await wait("document.querySelector('#aosSyncStatus').textContent.includes('Нажми «Войти через Google»')");
  await click('#aosSyncClose');

  await click('[data-screen=assistant]');
  assert.equal(await js("!!document.querySelector('.ios-warning')"), false);
  await wait("document.querySelector('#aiResults').textContent.includes('Подключите Google Таблицы')");

  await js('window.qaCancelShare=true');
  await click('#iosAssistantExport');
  await waitTime(80);
  assert.equal((await state()).profile.lastChatGPTExport, null);
  await js('window.qaCancelShare=false');
  await click('#iosAssistantExport');
  await wait("window.qaFilename?.endsWith('.md')");
  for (const title of ['QA synthetic income','QA synthetic expense','QA synthetic task','QA synthetic goal'])
    assert.match(await js('window.qaReport'), new RegExp(title));
  await click('#iosManagerSettings');
  await set('[name=managerUrl]', 'https://chatgpt.com/g/g-synthetic-test');
  await click('#modalSubmit');
  assert.equal(await js("document.querySelector('.ios-cta').href"), 'https://chatgpt.com/g/g-synthetic-test');
  assert.equal(await js("document.querySelectorAll('#aosSheetTrigger').length"), 1);

  await click('#profileSettingsTrigger');
  assert.equal(await js("document.querySelectorAll('.ios-settings-group').length"), 5);
  assert.equal(await js("!!document.querySelector('.v11-theme-card').getClientRects().length"), true);
  await shot('settings-mobile');
  await click('[data-theme-inline=light]');
  assert.equal(await js("document.documentElement.dataset.theme"), 'light');
  await click('[data-theme-inline=black]');
  assert.equal(await js("document.documentElement.dataset.theme"), 'black');
  await click('#securitySettings');
  assert.match(await getText('#modalTitle'), /Безопасность/);
  await click('#modalClose');
  await wait("document.querySelector('#modal[open] .ios-settings-screen')");
  assert.equal(await js("document.querySelector('#modalBody').scrollHeight > document.querySelector('#modalBody').clientHeight"), true);
  const themeColors = new Set();
  for (const theme of ['emerald','neonlime','graphite','light','black']) {
    await click('[data-theme-inline=' + theme + ']');
    themeColors.add(await js("getComputedStyle(document.documentElement).getPropertyValue('--ios-canvas').trim()"));
    assert.equal((await state()).profile.theme, theme);
  }
  assert.equal(themeColors.size, 5);
  for (const [id, title] of [
    ['profileSettings','Профиль'], ['financePreferences','Финансы и цели'],
    ['notificationSettings','Уведомления'], ['budgetSettings','Деньги до зарплаты'],
    ['bodySettings','Параметры тела'], ['openHistory','История изменений'],
    ['openTrash','Корзина'], ['openDiagnostics','Диагностика системы'],
    ['openRecurringFromSettings','Регулярные операции'], ['openKnowledgeBase','База мыслей'],
    ['installHelp','Установка на iPhone'], ['lockNow','Безопасность']
  ]) {
    await click('#' + id);
    assert.match(await getText('#modalTitle'), new RegExp(title), id);
    if (id === 'profileSettings') {
      await set('[name=name]', 'Тестовый профиль');
      await click('#modalSubmit');
      await wait("document.querySelector('#modal[open] .ios-settings-screen')");
      assert.match(await getText('#profileSettings'), /Тестовый профиль/);
      continue;
    }
    await click('#modalClose');
    await wait("document.querySelector('#modal[open] .ios-settings-screen')");
  }
  await js('window.confirm = () => false');
  await click('#resetData');
  assert.equal((await state()).transactions.length, after.transactions.length);
  await js('window.confirm = () => true');
  await js("window.prompt = () => 'synthetic-test-password'");
  await click('#exportEncryptedData');
  await wait("window.qaFilename?.endsWith('.aos')");
  assert.equal(await js("JSON.parse(window.qaReport).format"), 'AlexanderOSEncryptedBackup');
  await click('#exportChatGPT');
  await wait("window.qaFilename?.endsWith('.md')");
  await click('#exportData');
  await wait("window.qaFilename?.endsWith('.json')");
  const backup = await js('window.qaReport');
  const saved = await state();
  await js(`(() => { const input=document.querySelector('#importData');const transfer=new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(backup)}],'synthetic-backup.json',{type:'application/json'}));
    input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await wait("Boolean(localStorage.getItem('alexander_os_pre_import_backup'))");
  assert.deepEqual((await state()).transactions.map(item=>item.id),saved.transactions.map(item=>item.id));
  assert.deepEqual((await state()).accountTransfers.map(item=>item.id),saved.accountTransfers.map(item=>item.id));
  await click('#modalClose');
  await click('[data-screen=dashboard]');
  await click('#globalAdd');
  await click('[data-quick=weight]');
  assert.equal(await getText('#modalTitle'), 'Записать вес');
  await set('#modal [name=weight]', '88.8');
  await shot('weight-entry');
  await click('#modalSubmit');
  assert.equal((await state()).bodyLogs.at(-1).weight, 88.8);
  await click('#homeQuickIncome');
  await send('Emulation.setDeviceMetricsOverride', { width: 402, height: 440, deviceScaleFactor: 3, mobile: true });
  await wait("document.querySelector('#modalSubmit').getBoundingClientRect().bottom <= visualViewport.height");
  await js("document.querySelector('#modal [name=amount]').focus()");
  await wait("document.querySelector('#modal [name=amount]').getBoundingClientRect().bottom <= document.querySelector('#modalBody').getBoundingClientRect().bottom");
  await shot('operation-keyboard-viewport');
  await click('#modalCancel');
  assert.equal(await js("document.documentElement.scrollWidth <= innerWidth"), true);
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.reload');
  await wait("document.querySelector('#homeQuickIncome')");
  assert.equal((await state()).transactions.length, after.transactions.length);
  assert.equal(await getText('.home-today .home-overview-divider strong'), '+250 ₽');
  assert.deepEqual(exceptions, []);
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send('Emulation.setDeviceMetricsOverride', { width: 402, height: 874, deviceScaleFactor: 3, mobile: true });
  const navHeights = await js(`(() => {
    const nav = document.querySelector('.bottom-nav');
    const mobile = nav.getBoundingClientRect().height;
    document.documentElement.style.setProperty('--ios-nav-safe-bottom', '0px');
    const base = nav.getBoundingClientRect().height;
    document.documentElement.style.setProperty('--ios-nav-safe-bottom', '34px');
    const withInset = nav.getBoundingClientRect().height;
    document.documentElement.style.removeProperty('--ios-nav-safe-bottom');
    return [base, withInset, mobile];
  })()`);
  assert.deepEqual(navHeights, [54, 85, 85], 'compact tab bar with and without an iOS bottom inset');
  const geometry = [];
  for (const screen of ['dashboard','finance','growth','tasks','assistant']) {
    await click('.nav-item[data-screen=' + screen + ']');
    const layout = await js(`(() => {
      const box = selector => { const {left,width} = document.querySelector(selector).getBoundingClientRect(); return [left,width]; };
      return {viewport: innerWidth, shell:box('.app-shell'), header:box('.topbar'), content:box('#app'), nav:box('.bottom-nav'), scroll:document.documentElement.scrollWidth};
    })()`);
    for (const part of ['shell','header','content','nav']) assert.deepEqual(layout[part], [0,402], screen + ' ' + part);
    assert.equal(layout.scroll, layout.viewport, screen + ' horizontal overflow');
    assert.equal(await js("document.querySelector('.nav-item[aria-current=page]').dataset.screen"), screen);
    assert.equal(await js("document.querySelectorAll('.bottom-nav [aria-current=page]').length"), 1);
    assert.equal(await js("[...document.querySelectorAll('.bottom-nav .nav-item')].every(button => { const rect = button.getBoundingClientRect(); return rect.width >= 44 && rect.height >= 44; })"), true);
    await click('#aosSheetTrigger');
    assert.equal(await js("document.querySelector('#aosSyncDialog').open"), true);
    await click('#aosSyncClose');
    await click('#globalAdd');
    assert.equal(await js("document.querySelector('#modal').open"), true);
    await click('#modalClose');
    assert.equal(await js("document.querySelectorAll('#app details').length"), 0, screen);
    if (screen === 'growth') {
      await js(`(() => {
        const list = document.querySelector('.ios-goal-list');
        const sample = list.firstElementChild;
        for (let i = 0; i < 3; i++) {
          const card = sample.cloneNode(true);
          card.dataset.qaScrollCard = '';
          list.append(card);
        }
        window.scrollTo(0, document.documentElement.scrollHeight);
      })()`);
      assert.ok(await js('window.scrollY > 0'));
      await waitTime(160);
      const bottom = await js(`(() => {
        const main = document.querySelector('#app');
        const nav = document.querySelector('.bottom-nav');
        return {
          gap: nav.getBoundingClientRect().top - main.lastElementChild.getBoundingClientRect().bottom,
          shellPadding: getComputedStyle(document.querySelector('.app-shell')).paddingBottom,
          contentPadding: parseFloat(getComputedStyle(main).paddingBottom),
          navHeight: nav.getBoundingClientRect().height,
          overscroll: getComputedStyle(document.documentElement).overscrollBehaviorY
        };
      })()`);
      assert.equal(bottom.shellPadding, '0px');
      assert.equal(bottom.contentPadding - bottom.navHeight, 12);
      assert.equal(bottom.overscroll, 'none');
      assert.ok(bottom.gap >= 11 && bottom.gap <= 16, JSON.stringify(bottom));
      await shot('goals-scroll-bottom');
      await js("document.querySelectorAll('[data-qa-scroll-card]').forEach(card => card.remove()); window.scrollTo(0, 0)");
    }
    await shot('review-' + screen);
    geometry.push([screen,layout]);
  }
  await click('.nav-item[data-screen=finance]');
  for (const [tab,selector] of [['operations','[data-add-transaction=expense]'],['accounts','#addAccount'],['obligations','#addObligation']]) {
    await click('[data-finance-tab=' + tab + ']');
    if (tab === 'accounts') {
      await wait("document.querySelector('#aosTransferHistory')");
      assert.match(await getText('#aosTransferHistory'), /100,25 ₽/);
      assert.equal(await js("document.querySelectorAll('#aosTransferHistory .aos-transfer-row').length"), 1);
      assert.match(await getText('#aosTransferHistory time'), /28 нояб.*2026/);
      assert.equal(await js("document.querySelector('#aosTransferHistory .aos-reverse-transfer').getBoundingClientRect().height >= 44"), true);
      await js("window.scrollTo(0, document.documentElement.scrollHeight)");
      await shot('finance-transfers');
      await js('window.scrollTo(0, 0)');
    }
    await shot('finance-' + tab + '-refresh');
    await click(selector);
    assert.equal(await js("document.querySelector('#modal').open"), true, tab);
    await click('#modalClose');
  }
  await click('[data-finance-tab=overview]');
  assert.equal(await js("document.querySelectorAll('#expenseTrend').length"), 1);
  assert.equal(await js("!!document.querySelector('.finance-tool-grid, #aosPlanFact, .finance-support-section, .finance-capital-panel')"), false);
  assert.equal(await js("getComputedStyle(document.querySelector('.finance-tabs')).position"), 'static');
  await js('window.scrollTo(0, document.documentElement.scrollHeight)');
  await waitTime(160);
  assert.equal(await js("document.querySelector('#floatingAdd').getAttribute('aria-hidden')"), 'true');
  assert.equal(await js("document.querySelector('.finance-tool-list').getBoundingClientRect().bottom <= document.querySelector('.bottom-nav').getBoundingClientRect().top"), true);
  assert.equal(await js("document.querySelectorAll('#openFinanceCapital,#iosInvestments').length"), 0);
  for (const [id, title] of [['openFinanceIncomeTarget','Цель по доходу'],['openMonthCompare','Сравнение периодов'],['openFinancialCalendar','Финансовый календарь'],['openRecurringRules','Регулярные операции']]) {
    await click('#' + id);
    assert.match(await getText('#modalTitle'), new RegExp(title));
    const sheet = await js(`(() => {
      const modal = document.querySelector('#modal');
      const body = document.querySelector('#modalBody');
      return [modal.classList.contains('ios-finance-tool-dialog'), modal.getBoundingClientRect().height, body.scrollWidth, body.clientWidth];
    })()`);
    assert.equal(sheet[0], true, id);
    assert.ok(sheet[2] <= sheet[3] + 1, id + ' horizontal overflow');
    if (id === 'openFinanceIncomeTarget') assert.ok(sheet[1] < 430, id + ' unnecessarily tall sheet');
    if (id === 'openFinancialCalendar') {
      await click('[data-calendar-day="2026-11-28"]');
      assert.match(await getText('#calendarDayDetails'), /500 ₽.*250 ₽/);
    }
    await shot('finance-tool-' + id);
    if (id === 'openMonthCompare') {
      assert.match(await getText('#modalBody'), /Доходы минус расходы/);
    }
    if (id === 'openFinanceIncomeTarget') {
      await js("const select = document.querySelector('#incomeReviewMonth'); select.value='2026-10';select.dispatchEvent(new Event('change',{bubbles:true}))");
      assert.match(await getText('#modalBody'), /1 000 ₽/);
    }
    await click('#modalClose');
  }
  await js('window.scrollTo(0,0)');
  await click('[data-finance-tab=accounts]');
  await shot('finance-all-balances');
  assert.equal(await js("document.querySelectorAll('#openFinanceCapital').length"), 1);
  await click('#openFinanceCapital');
  assert.match(await getText('#modalTitle'), /Динамика капитала/);
  assert.equal(await js("Boolean(document.querySelector('#modalBody svg'))"), true);
  await shot('finance-capital-trend');
  await click('#modalClose');
  assert.equal(await js("document.querySelectorAll('.finance-balance-summary').length"), 1);
  assert.equal(await js("document.querySelectorAll('.finance-balance-list li').length"), initial.accounts.length);
  assert.match(await getText('.finance-balance-list'), /15 407,06 ₽.*75 100,25 ₽/);
  assert.equal(await getText('.finance-balance-total'), '90 507,31 ₽');
  await click('.nav-item[data-screen=growth]');
  for (const [tab,selector] of [['wish','#iosAddLifeItem'],['dream','#iosAddLifeItem'],['goals','#addGoal']]) {
    await click('[data-goal-view=' + tab + ']');
    await click(selector);
    assert.equal(await js("document.querySelector('#modal').open"), true, tab);
    await click('#modalClose');
  }
  await click('.nav-item[data-screen=tasks]');
  for (const id of ['health','nutrition']) {
    await click('[data-plan-module=' + id + ']');
    assert.equal(await js("document.querySelector('#modal').open"), true, id);
    await click('#modalClose');
  }
  assert.equal(await js("!!document.querySelector('#addTaskWeekGoal, .task-ideas-link, #openLifeMapFromTasks')"), false);
  await click('[data-task-filter=week]');
  assert.equal(await js("!!document.querySelector('#addTaskWeekGoal')"), true);
  await click('#taskPrevWeek');
  await click('#taskNextWeek');
  await click('[data-task-filter=today]');
  await click('#iosPlanCalendar');
  assert.equal(await js("document.querySelectorAll('[data-plan-date]').length"), 7);
  await click('#modalClose');
  await click('[data-plan-module=notes]');
  assert.equal(await js("document.querySelector('[data-task-filter=notes]').classList.contains('active')"), true);
  await click('[data-task-filter=plan]');
  assert.equal(await js("document.querySelector('#taskSearch').type"), 'search');
  await click('[data-go=projects]');
  assert.equal(await js('document.body.dataset.screen'), 'projects');
  await click('.nav-item[data-screen=tasks]');
  await click('[data-task-filter=today]');
  await click('[data-plan-module=habits]');
  assert.equal(await js("document.querySelector('#habitDynamics').getClientRects().length > 0"), true);
  await click('.nav-item[data-screen=assistant]');
  await click('#iosAssistantHistory');
  assert.equal(await js("!!document.querySelector('.senyaav-ai-dialog[open]')"), true);
  await js("document.querySelector('.senyaav-ai-dialog').close()");
  await click('.nav-item[data-screen=dashboard]');
  await shot('acceptance-home-full-width');
  await click('[data-screen=finance]');
  await click('[data-finance-tab=obligations]');
  assert.match(await getText('.ios-finance-kpis'), /Нет данных/);
  await click('#addObligation');
  await set('#modal [name=title]', 'QA synthetic credit');
  await set('#modal [name=type]', 'debt');
  await set('#modal [name=amount]', '125.35');
  await click('#modalSubmit');
  const debtBefore = await state();
  await click('.settle-obligation');
  await click('#modalSubmit');
  const debtAfter = await state();
  assert.equal(debtAfter.obligations.at(-1).status, 'paid');
  assert.equal(debtAfter.transactions.length, debtBefore.transactions.length + 1);
  assert.equal(debtAfter.transactions.at(-1).amount, 125.35);
  assert.equal(debtAfter.transactions.at(-1).type, 'expense');
  assert.equal(Math.round((debtBefore.accounts[0].balance - debtAfter.accounts[0].balance) * 100), 12535);
  await click('[data-finance-tab=accounts]');
  await click('#addAccount');
  await set('#modal [name=name]', 'QA savings account');
  await set('#modal [name=type]', 'savings');
  await click('#modalSubmit');
  const savingsBefore = await state();
  const newSavings = savingsBefore.accounts.find(account => account.name === 'QA savings account');
  assert.equal(newSavings.type, 'savings');
  await send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  await click('[data-finance-tab=operations]');
  await click('[data-add-transaction=transfer]');
  assert.equal(await js("document.querySelector('#modal [name=date]').value"), '2026-11-28');
  await set('#modal [name=amount]', '40.25');
  await set('#modal [name=accountId]', 'reserve');
  await js("document.querySelector('#modal [name=accountId]').dispatchEvent(new Event('change',{bubbles:true}))");
  await set('#modal [name=targetAccountId]', newSavings.id);
  await click('#modalSubmit');
  const savingsAfter = await state();
  assert.equal(savingsAfter.accounts.find(a => a.id === newSavings.id).balance, 40.25);
  assert.equal(Math.round((savingsBefore.accounts.find(a => a.id === 'reserve').balance - savingsAfter.accounts.find(a => a.id === 'reserve').balance) * 100), 4025);
  assert.equal(savingsAfter.accountTransfers.length, savingsBefore.accountTransfers.length + 1);
  assert.equal(savingsAfter.transactions.length, savingsBefore.transactions.length);
  await send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Moscow' });
  assert.deepEqual(exceptions, []);
  console.log(JSON.stringify({geometry}));
  console.log(JSON.stringify({ result: 'passed', savingsTransfer: 40.25, creditPayment: 125.35, dayIncome: 500, dayExpense: 250, dayNet: 250, mainBefore: initial.accounts[0].balance, mainAfter: after.accounts[0].balance, mainAfterTransfer: transferred.accounts[0].balance, reserveAfterTransfer: transferred.accounts[1].balance, newTransactions: 2, sheetRows: Object.fromEntries(Object.entries(sheets).map(([tab, rows])=>[tab, rows.length-1])), environment: 'Chromium emulation and in-browser Sheets API fixture' }, null, 2));
} finally {
  socket?.close();
  chrome.kill();
  server.close();
  await Promise.race([once(chrome, 'exit').catch(()=>{}), waitTime(1200)]);
  await rm(profile, {recursive:true, force:true}).catch(()=>{});
}
