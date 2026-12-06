// Serve the checkout on 127.0.0.1:4173 before running this test with Node 22+ and Playwright.
// AOS_BROWSER and AOS_PLAYWRIGHT_MODULE can select preinstalled Chromium and Playwright.
import assert from 'node:assert/strict';
const {chromium} = await import(process.env.AOS_PLAYWRIGHT_MODULE || 'playwright');
import {mkdir,writeFile} from 'node:fs/promises';
const browser = await chromium.launch({executablePath:process.env.AOS_BROWSER || undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
const context = await browser.newContext({viewport:{width:402,height:874},deviceScaleFactor:2,isMobile:true,hasTouch:true,timezoneId:'Europe/Moscow',reducedMotion:'reduce'});
const page=await context.newPage();
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
const folder=process.env.AOS_SCREENSHOTS || '/tmp/aos-redesign-review';
await mkdir(folder,{recursive:true});
const time = new Date();
const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(time);
const month = date.slice(0,7);
const past = month+'-01';
const sheet='isolated-test-sheet-not-real';
const aiHeaders = ['ID','Дата и время проверки','AI-специалист','Направление','Источник данных','Период анализа','Подтверждённый факт','Вывод','Риск или возможность','Рекомендация','Приоритет','Статус','Следующая проверка','Подтверждение исполнения'];
await page.addInitScript(({sheet,date,past,aiHeaders})=>{
  if (!localStorage.getItem('aos-redesign-qa')) {
    const tx = (id,type,amount,date,category,title) => ({id,type,amount,date,category,title,accountId:'main',createdAt:date+'T07:00:00Z'});
    localStorage.setItem('alexander_os_v1',JSON.stringify({version:14,profile:{cushionTarget:150000},accounts:[
      {id:'main',name:'Основной',type:'card',baseBalance:40000,isDefault:true},
      {id:'reserve',name:'Подушка',type:'savings',purpose:'cushion',baseBalance:76000},
      {id:'wishes',name:'Желания',type:'savings',baseBalance:14000},
      {id:'invest',name:'Инвестиции',type:'investment',baseBalance:11000}],
      transactions:[tx('qa-in','income',65000,past,'salary','Тестовый доход'),tx('qa-out','expense',1300,date,'groceries','Продукты'),tx('qa-coffee','expense',260,date,'cafes','Кафе'),tx('qa-trip','expense',750,past,'transport','Транспорт')],
      accountTransfers:[],obligations:[
        {id:'loan',title:'Тестовый кредит',amount:28000,type:'debt',status:'open',initialAmount:56000,dueDate:date,monthlyPayment:5000},
        {id:'closed',title:'Закрытый кредит',amount:500,type:'debt',status:'paid'}],
      snapshots:[{date:past,assets:121000,capital:71000},{date,assets:203690,capital:175690}],
      tasks:[{id:'qa-task',title:'Сохранённая задача',status:'todo'}],projects:[{id:'qa-project',name:'Сохранённый проект'}],
      goals:[{id:'qa-goal',title:'Финансовая подушка',current:76000,target:150000,unit:'₽',deadline:'2027-05-01'}],
      lifeMap:[{id:'wish',title:'Apple Watch',type:'wish',budget:38000,status:'saved',savedAmount:9000},
        {id:'dream',title:'Mercedes',type:'dream',budget:2000000,priority:'high',status:'planned'},
        {id:'arch',title:'Тестовое достижение',type:'done',originalType:'wish',status:'done',completedAt:date+'T12:00:00Z'}]
    }));
    localStorage.setItem('aos_gsheets_sync_v1',JSON.stringify({clientId:'isolated.apps.googleusercontent.com',spreadsheetId:sheet,includePlan:true,goalsSpreadsheetId:'isolated-goals-sheet-not-real'}));
    localStorage.setItem('aos-redesign-qa','1');
  }
  window.qaWrites=0;
  window.qaFormula=false;
  window.google={accounts:{oauth2:{initTokenClient:options=>({requestAccessToken:()=>window.qaCloseOAuth ? options.error_callback({type:'popup_closed'}) : options.callback({access_token:'isolated-fake',expires_in:3600})}),revoke(){}}}};
  const network=window.fetch.bind(window);
  window.fetch=async (input,options={})=>{
    const url=new URL(String(input),location.href);
    if (url.origin!=='https://sheets.googleapis.com') return network(input,options);
    const path=url.pathname.split('/')[3];
    if (!options.headers?.Authorization?.endsWith('isolated-fake')) throw Error('Invalid test token');
    const ranges=url.searchParams.getAll('ranges');
    if (path==='isolated-goals-sheet-not-real' && !options.method) return Response.json({valueRanges:[{values:[['№','Цель','Формулировка','План достижения','Ориентиры и критерии'],[1,'Финансовая подушка безопасности','Тестовая цель','План','150 000 ₽'],[2,'Здоровье','Тестовая цель','План','Критерий']]}]});
    if (!path?.startsWith(sheet)) throw Error('Production API blocked');
    const names=['AOS_Операции','AOS_Переводы','AOS_Обязательства','AOS_Счета','AOS_Лимиты','AOS_Задачи','AOS_Проекты','AOS_Цели','AOS_Желания_и_мечты','AOS_AI_Результаты'];
    if (url.searchParams.has('fields')) return Response.json({sheets:names.map(title=>({properties:{title}}))});
    const tabs=JSON.parse(sessionStorage.qaRemote || '{}');
    const rangeName=range=>range.match(/^'([^']+)'!/)[1];
    if (options.method==='POST') {
      for (const update of JSON.parse(options.body).data) tabs[rangeName(update.range)]=update.values;
      sessionStorage.qaRemote=JSON.stringify(tabs);
      window.qaWrites++;
      return Response.json({});
    }
    return Response.json({valueRanges:ranges.map(range=>{
      const name=rangeName(range);
      if (window.qaFormula && url.searchParams.get('valueRenderOption')==='FORMULA') return {range,values:[['=SUM(1,2)']]};
      return {range,values:name==='AOS_AI_Результаты'? [aiHeaders,['qa-ai',new Date().toISOString(),'QA','Прогноз капитала','Google Sheets: AOS_Сводка','3 мес.','Подтверждённый тестовый факт','Проверочный инсайт','','Тестовая рекомендация','Высокий','Открыто'],['qa-work',new Date().toISOString(),'QA','Финансы','Google Sheets: AOS_Сводка','3 мес.','CPI и конверсии выросли','Рекламная кампания','','Проверить CPI','Высокий','Открыто']] : tabs[name] || []};
    })});
  };
},{sheet,date,past,aiHeaders});
await context.route(/^https?:\/\//,route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
const url='http://127.0.0.1:4173/';
const nav=screen=>page.locator('.nav-item[data-screen="'+screen+'"]').click();
const fin=screen=>page.locator('[data-a2-finance="'+screen+'"]').click();
const goals=screen=>page.locator('[data-a2-goals="'+screen+'"]').click();
const text=selector=>page.locator(selector).first().innerText();
const wait=async (selector)=>page.locator(selector).first().waitFor({timeout:6000});
const save=async name=>{
  await page.evaluate(()=>window.scrollTo(0,0));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,name+' horizontal overflow');
  await page.screenshot({path:folder+'/'+name+'.png',animations:'disabled',fullPage:true});
};
try {
  await page.goto(url);
  await wait('#a2AddOperation');
  await page.waitForFunction(()=>!document.querySelector('#appSplash'));
  assert.deepEqual(await page.locator('.nav-item').allTextContents(),['Главная','Финансы','Цели','AI']);
  assert.match(await text('.a2-capital .a2-total'),/175\s*690/);
  await page.locator('[data-a2-capital="gross"]').click();
  assert.match(await text('.a2-capital .a2-total'),/203\s*690/);
  await page.locator('[data-a2-capital="net"]').click();
  assert.equal(await page.locator('#a2AddOperation').innerText(),'');
  await page.locator('#a2AddOperation').click();
  const expenseHeight = (await page.locator('#modal').boundingBox()).height;
  await page.locator('[data-ios-operation="income"]').click();
  assert.ok(Math.abs((await page.locator('#modal').boundingBox()).height-expenseHeight) <= 1);
  await page.locator('#modalClose').click();
  await save('01-home');
  await page.locator('#profileSettingsTrigger').click();
  await wait('#profileSettings');
  await save('12-settings-profile');
  await page.locator('#profileSettings').click();
  await wait('.a2-tone-picker');
  await page.locator('[data-theme-inline="neonlime"]').click();
  assert.equal(await page.locator('html').getAttribute('data-aos-tone'),'neonlime');
  assert.equal(await page.locator('#modal .btn.primary').evaluate(el=>getComputedStyle(el).backgroundImage.includes('18, 217, 177')),true);
  await save('13-profile');
  await page.locator('[data-theme-inline="emerald"]').click();
  await page.locator('#modalClose').click();
  await page.waitForFunction(()=>document.querySelector('#modalTitle').textContent==='Настройки');
  await page.locator('#modalClose').click();
  await nav('finance');
  await save('02-accounts');
  await fin('operations');
  assert.match(await text('#a2OperationList'),/Продукты/);
  await page.locator('#a2Search').fill('кафе');
  assert.doesNotMatch(await text('#a2OperationList'),/Продукты/);
  await page.locator('#a2Search').fill('');
  await save('03-operations');
  await fin('overview');
  await wait('.a2-donut');
  await save('04-analytics');
  await fin('obligations');
  assert.match(await text('.a2-debt-summary .a2-total'),/28\s*000/);
  assert.equal(await page.locator('.a2-debt-title').count(),1);
  await save('05-debts');
  await nav('growth');
  await save('06-goals');
  const goalsMenuY = (await page.locator('[data-a2-goals="goals"]').boundingBox()).y;
  assert.equal(await page.locator('[data-a2-goals="goals"]').innerText(),'Все цели');
  await goals('wish');
  assert.equal((await page.locator('[data-a2-goals="goals"]').boundingBox()).y,goalsMenuY);
  assert.match(await text('.a2-wish-budget'),/Всего нужно на желания 38\s*000/);
  assert.match(await text('.a2-wish-budget'),/Осталось накопить 24\s*000/);
  assert.match(await text('[data-a2-life]'),/9\s*000/);
  await save('07-wishes');
  await page.locator('[data-a2-life="wish"]').click();
  await page.locator('#modal [name=budget]').fill('39000');
  await page.locator('#modalSubmit').click();
  assert.match(await text('[data-a2-life]'),/39\s*000/);
  await goals('dream');
  await save('08-dreams');
  await page.locator('[data-a2-life="dream"]').click();
  await page.locator('#modal [name=status]').selectOption('done');
  await page.locator('#modalSubmit').click();
  await goals('archive');
  await page.locator('[data-a2-archive="dream"]').click();
  assert.match(await text('[data-a2-life]'),/Mercedes/);
  await page.locator('[data-a2-archive="all"]').click();
  await goals('archive');
  assert.match(await text('#app'),/Тестовое достижение/);
  await save('09-archive');
  await nav('assistant');
  await page.locator('#aosSheetTrigger').click();
  await wait('#aosSyncLogin');
  await page.locator('#aosSyncSettings summary').click();
  assert.equal(await page.locator('#aosGoogleClient').inputValue(),'isolated.apps.googleusercontent.com');
  await page.locator('#aosSyncSettings summary').click();
  await save('11-settings');
  await page.evaluate(()=>{window.qaCloseOAuth=true;});
  await page.locator('#aosSyncLogin').click();
  assert.match(await text('#aosSyncStatus'),/Окно входа закрыто/);
  assert.equal(await page.locator('#aosSyncLogin').isEnabled(),true);
  await page.evaluate(()=>{window.qaCloseOAuth=false;});
  await page.locator('#aosSyncLogin').click();
  await wait('#aosSheetTrigger[data-sync-state="success"]');
  await page.locator('#aosSyncClose').click();
  await wait('[data-a2-ai]');
  assert.equal(await page.locator('[data-a2-ai="qa-work"]').count(),0);
  await save('10-ai');
  await nav('growth');
  await goals('goals');
  assert.equal(await page.locator('#app [data-a2-goal]').count(),2);
  await save('06-goals');
  await nav('finance');
  await fin('accounts');
  await page.locator('#a2Transfer').click();
  await page.locator('#modal [name=amount]').fill('300');
  await page.locator('#modal [name=targetAccountId]').selectOption('reserve');
  await page.locator('#modalSubmit').click();
  await page.waitForFunction(()=>!document.querySelector('#modal').open);
  await fin('operations');
  assert.match(await text('#a2OperationList'),/Перевод между счетами/);
  assert.match(await text('.a2-value strong'),/65\s*000/);
  await page.locator('[data-a2-operation="qa-out"]').click();
  await page.locator('#modal [name=title]').fill('Продукты обновлено');
  await page.locator('#modalSubmit').click();
  assert.match(await text('#a2OperationList'),/Продукты обновлено/);
  await page.locator('#globalAdd').click();
  await page.locator('#modal [name=amount]').fill('215');
  await page.locator('#modal [name=category]').selectOption('groceries');
  await page.locator('#modalSubmit').click();
  await page.waitForFunction(()=>!document.querySelector('#modal').open);
  await page.waitForFunction(()=>window.AlexanderSheetsStatus().current);
  const persisted=await page.evaluate(()=>JSON.parse(localStorage.alexander_os_v1));
  assert.equal(persisted.accountTransfers.length,1);
  assert.equal(persisted.transactions.length,5);
  assert.equal(persisted.tasks[0].id,'qa-task');
  assert.equal(persisted.projects[0].id,'qa-project');
  const saved=await page.evaluate(()=>JSON.parse(sessionStorage.qaRemote));
  assert.equal(new Set(saved.AOS_Операции.slice(1).map(row=>row[0])).size,5);
  assert.equal(saved.AOS_Переводы.length,2);
  await page.evaluate(()=>{window.qaFormula=true;});
  await page.locator('[data-a2-operation="qa-out"]').click();
  await page.locator('#modal [name=title]').fill('Проверка формулы');
  const writesBeforeFormulaCheck=await page.evaluate(()=>window.qaWrites);
  await page.locator('#modalSubmit').click();
  await page.waitForFunction(()=>window.AlexanderSheetsStatus().error);
  assert.equal(await page.evaluate(()=>window.qaWrites),writesBeforeFormulaCheck);
  assert.match(await page.locator('#aosSyncStatus').textContent(),/есть формулы/);
  await page.evaluate(()=>{window.qaFormula=false;});
  await nav('assistant');
  await page.locator('#aosSheetTrigger').click();
  await page.locator('#aosSyncNow').click();
  await wait('#aosSheetTrigger[data-sync-state="success"]');
  await page.locator('#aosSyncClose').click();
  // Verify the service worker cache, including the newly added artwork and styles.
  await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
  const warm = [];
  for (let i=0;i<5;i++) {
    await page.reload();
    await wait('#a2AddOperation');
    await page.waitForFunction(()=>performance.getEntriesByName('first-contentful-paint').length > 0);
    warm.push(await page.evaluate(()=>Math.round(performance.getEntriesByName('first-contentful-paint')[0].startTime)));
  }
  await context.setOffline(true);
  await page.reload();
  await wait('#a2AddOperation');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.alexander_os_v1).transactions.length),5);
  await page.locator('#a2AddOperation').click();
  await page.locator('#modal [name=amount]').fill('120');
  await page.locator('#modal [name=category]').selectOption('groceries');
  await page.locator('#modalSubmit').click();
  await page.waitForFunction(()=>!document.querySelector('#modal').open);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.alexander_os_v1).transactions.length),6);
  await context.setOffline(false);
  await nav('assistant');
  await page.locator('#aosSheetTrigger').click();
  await page.locator('#aosSyncLogin').click();
  await wait('#aosSheetTrigger[data-sync-state="success"]');
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.qaRemote).AOS_Операции.length),7);
  await page.locator('#aosSyncClose').click();
  for (const width of [320,390,430]) {
    await page.setViewportSize({width,height:874});
    for (const screen of ['dashboard','finance','growth','assistant']) {
      await nav(screen);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,`Overflow on ${screen} at ${width}px`);
      assert.equal(await page.locator('.nav-item').count(),4);
    }
  }
  await page.evaluate(() => {
    const store = JSON.parse(localStorage.alexander_os_v1);
    const sample = store.transactions[0];
    for (let i = 0; i < 1000; i++) store.transactions.push({...sample,id:'large-'+i,title:'Нагрузка '+i,amount:1});
    localStorage.alexander_os_v1 = JSON.stringify(store);
  });
  await page.reload();
  await nav('finance');
  await fin('operations');
  assert.equal(await page.locator('[data-a2-operation]').count(),40);
  await page.locator('#a2MoreOperations').click();
  assert.equal(await page.locator('[data-a2-operation]').count(),80);
  await page.locator('#a2Search').fill('Нагрузка 999');
  assert.equal(await page.locator('[data-a2-operation]').count(),1);
  await page.locator('#a2Search').fill('');
  await page.evaluate(() => window.scrollTo(0,document.body.scrollHeight));
  await nav('dashboard');
  assert.equal(await page.evaluate(() => window.scrollY),0);
  await nav('assistant');
  await page.locator('.a2-insight-link').click();
  await wait('.a2-ai-details');
  await page.locator('#modalClose').click();
  assert.deepEqual(errors,[]);
  const summary={screens:13,viewport:'402 × 874 Chromium mobile',warmFcpMs:warm,offlineReload:true,uncaughtErrors:errors,transactions:6,transfers:1,formulaWriteBlocked:true,profileTheme:true,popupCloseRecovery:true,viewportWidths:[320,390,402,430],largeHistory:1000};
  await writeFile(folder+'/qa.json',JSON.stringify(summary,null,2));
  console.log(summary);
} finally {await browser.close();}
